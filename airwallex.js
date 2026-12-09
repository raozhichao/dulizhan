import { createHmac, timingSafeEqual } from 'node:crypto';

const sandbox = 'https://api.sandbox.airwallex.com';
const credentials = ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY',
  'AIRWALLEX_WEBHOOK_SECRET', 'AIRWALLEX_ACCOUNT_ID'];
const currencies = new Set(['USD', 'HKD', 'EUR']);

function failure(message, status) {
  return Object.assign(new Error(message), { status });
}

export function airwallexEnabled(env = process.env) {
  return env.AIRWALLEX_MODE === 'sandbox' && credentials.every(key => Boolean(env[key]?.trim()));
}

function requireSandbox(env) {
  if (!airwallexEnabled(env)) throw failure('Airwallex sandbox is not configured.', 503);
}

async function call(fetchImpl, endpoint, options) {
  let response;
  try {
    response = await fetchImpl(sandbox + endpoint, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw failure('Airwallex sandbox is temporarily unreachable. Retry the same invoice.', 502);
  }

  let payload;
  try { payload = await response.json(); } catch {
    throw failure('Airwallex sandbox returned an unreadable response.', 502);
  }
  return { response, payload };
}

async function authenticate(fetchImpl, env) {
  const { response, payload } = await call(fetchImpl, '/api/v1/authentication/login', {
    method: 'POST',
    headers: { 'x-client-id': env.AIRWALLEX_CLIENT_ID, 'x-api-key': env.AIRWALLEX_API_KEY },
  });
  if (!response.ok || typeof payload?.token !== 'string' || !payload.token) {
    throw failure('Airwallex sandbox authentication failed.', 502);
  }
  return { Authorization: 'Bearer ' + payload.token, 'Content-Type': 'application/json' };
}

function returnUrl(env) {
  if (!env.AIRWALLEX_RETURN_URL) return undefined;
  try {
    const url = new URL(env.AIRWALLEX_RETURN_URL);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Invalid configuration is reported below. */ }
  throw failure('AIRWALLEX_RETURN_URL must be an HTTPS URL.', 503);
}

function minorUnits(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(cents - value * 100) > 0.00001) return undefined;
  return cents;
}

export async function createAirwallexIntent({
  bill, requestId, intentId, fetchImpl = fetch, env = process.env,
}) {
  requireSandbox(env);
  const successUrl = returnUrl(env);
  if (!bill || typeof bill.id !== 'string' || !bill.id || bill.id.length > 64
    || !Number.isSafeInteger(bill.amount) || bill.amount <= 0
    || !currencies.has(bill.currency) || typeof requestId !== 'string'
    || !requestId || requestId.length > 64) {
    throw failure('Invalid invoice or payment request identifier.', 400);
  }

  const headers = await authenticate(fetchImpl, env);
  const prefix = '/api/v1/pa/payment_intents';
  async function retrieve(id) {
    return call(fetchImpl, prefix + '/' + encodeURIComponent(id), { headers });
  }
  let result;
  if (intentId) {
    result = await retrieve(intentId);
  } else {
    result = await call(fetchImpl, prefix + '/create', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        amount: bill.amount / 100, currency: bill.currency, merchant_order_id: bill.id,
        request_id: requestId, ...(successUrl ? { return_url: successUrl } : {}),
      }),
    });
    if (!result.response.ok && result.payload?.code === 'duplicate_request') {
      const query = new URLSearchParams({ merchant_order_id: bill.id });
      const listed = await call(fetchImpl, prefix + '?' + query, { headers });
      const items = listed.payload?.items;
      const matching = Array.isArray(items) && items.find(item => item.request_id === requestId);
      if (listed.response.ok && matching?.id) result = await retrieve(matching.id);
    }
  }

  const { response, payload } = result;
  if (!response.ok || typeof payload?.id !== 'string' || !payload.id
    || (intentId && payload.id !== intentId) || payload.merchant_order_id !== bill.id
    || payload.currency !== bill.currency || minorUnits(payload.amount) !== bill.amount) {
    throw failure('Airwallex sandbox could not confirm the intended checkout.', 502);
  }
  if (payload.status === 'SUCCEEDED' || payload.status === 'PENDING' || payload.status === 'PENDING_REVIEW') {
    return { intentId: payload.id, currency: bill.currency, env: 'demo', successUrl, pending: true };
  }
  if (payload.status === 'CANCELLED') throw failure('This payment attempt expired. A replacement attempt is required.', 409);
  if (typeof payload.client_secret !== 'string' || !payload.client_secret) {
    throw failure('Airwallex sandbox did not return checkout credentials.', 502);
  }
  return { intentId: payload.id, clientSecret: payload.client_secret, currency: bill.currency, env: 'demo', successUrl };
}

export function verifyAirwallexEvent(raw, headers, { env = process.env, now = Date.now() } = {}) {
  requireSandbox(env);
  const timestamp = headers.get?.('x-timestamp') ?? headers['x-timestamp'];
  const signature = headers.get?.('x-signature') ?? headers['x-signature'];
  if (typeof timestamp !== 'string' || !/^\d{13}$/.test(timestamp)
    || Math.abs(now - Number(timestamp)) > 300_000
    || typeof signature !== 'string' || !/^[\da-f]{64}$/i.test(signature)) {
    throw failure('Invalid Airwallex webhook signature or timestamp.', 401);
  }
  const calculated = createHmac('sha256', env.AIRWALLEX_WEBHOOK_SECRET).update(timestamp).update(raw).digest();
  if (!timingSafeEqual(calculated, Buffer.from(signature, 'hex'))) {
    throw failure('Invalid Airwallex webhook signature or timestamp.', 401);
  }

  let event;
  try { event = JSON.parse(raw.toString()); } catch {
    throw failure('Invalid Airwallex webhook body.', 400);
  }
  if (event?.account_id !== env.AIRWALLEX_ACCOUNT_ID) {
    throw failure('Unexpected Airwallex merchant account.', 403);
  }
  const object = event.data?.object;
  if (typeof event.id !== 'string' || !event.id || typeof event.name !== 'string' || !object) {
    throw failure('Incomplete Airwallex webhook body.', 400);
  }
  return {
    id: event.id, name: event.name, accountId: event.account_id,
    paymentIntentId: event.name.startsWith('payment_intent.') ? object.id : object.payment_intent_id,
    amountMinor: minorUnits(object.amount), currency: object.currency, status: object.status,
    merchantOrderId: object.merchant_order_id, object,
  };
}

