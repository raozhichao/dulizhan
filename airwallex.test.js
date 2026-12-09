import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { airwallexEnabled, createAirwallexIntent, verifyAirwallexEvent } from './airwallex.js';

const env = {
  AIRWALLEX_MODE: 'sandbox', AIRWALLEX_CLIENT_ID: 'stub-client', AIRWALLEX_API_KEY: 'stub-key',
  AIRWALLEX_WEBHOOK_SECRET: 'stub-secret', AIRWALLEX_ACCOUNT_ID: 'acct-local',
  AIRWALLEX_RETURN_URL: 'https://example.test/return',
};
const bill = { id: 'BILL-1', amount: 15025, currency: 'USD' };
const providerIntent = {
  id: 'int_test', merchant_order_id: bill.id, client_secret: 'stub-client-secret',
  amount: 150.25, currency: 'USD', status: 'REQUIRES_PAYMENT_METHOD',
};
const requestId = 'dd65a447-d96e-48dd-b7d6-0aec9f366c10';

test('sandbox-only intent creation uses integer bill data and a stable request ID', async () => {
  assert.equal(airwallexEnabled(env), true);
  assert.equal(airwallexEnabled({ ...env, AIRWALLEX_MODE: 'production' }), false);
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return Response.json(calls.length === 1 ? { token: 'stub-token' } : providerIntent);
  };
  const checkout = await createAirwallexIntent({ bill, requestId, env, fetchImpl });
  assert.equal(calls[0].url, 'https://api.sandbox.airwallex.com/api/v1/authentication/login');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer stub-token');
  assert.equal(calls[1].url, 'https://api.sandbox.airwallex.com/api/v1/pa/payment_intents/create');
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    amount: 150.25, currency: 'USD', merchant_order_id: 'BILL-1',
    request_id: requestId, return_url: 'https://example.test/return',
  });
  assert.deepEqual(checkout, {
    intentId: 'int_test', clientSecret: 'stub-client-secret',
    currency: 'USD', env: 'demo', successUrl: 'https://example.test/return',
  });
});

test('retrieval prevents reopening a captured checkout and rejects mismatched merchant invoices', async () => {
  const first = { token: 'stub-token' };
  const fixture = intent => async url => {
    if (url.endsWith('/login')) return Response.json(first);
    assert.ok(url.endsWith('/payment_intents/int_test'));
    return Response.json(intent);
  };
  const intentId = 'int_test';
  const checkout = await createAirwallexIntent({
    bill, requestId, env, intentId, fetchImpl: fixture({ ...providerIntent, status: 'SUCCEEDED' }),
  });
  assert.equal(checkout.pending, true);
  assert.equal(checkout.clientSecret, undefined);
  await assert.rejects(createAirwallexIntent({
    bill, requestId, env, intentId, fetchImpl: fixture({ ...providerIntent, currency: 'HKD' }),
  }), { status: 502 });
});

test('signed events verify raw bytes, time window and exact merchant account', () => {
  const now = 1800000000000;
  const event = {
    id: 'evt_test', name: 'payment_intent.succeeded', account_id: 'acct-local',
    data: { object: { ...providerIntent, status: 'SUCCEEDED' } },
  };
  const raw = Buffer.from(JSON.stringify(event, null, 2));
  const signature = createHmac('sha256', env.AIRWALLEX_WEBHOOK_SECRET)
    .update(String(now)).update(raw).digest('hex');
  const headers = new Headers({ 'x-timestamp': String(now), 'x-signature': signature });
  const result = verifyAirwallexEvent(raw, headers, { env, now });
  assert.deepEqual(result, {
    id: 'evt_test', name: 'payment_intent.succeeded', accountId: 'acct-local',
    paymentIntentId: 'int_test', amountMinor: 15025, currency: 'USD',
    status: 'SUCCEEDED', merchantOrderId: 'BILL-1', object: event.data.object,
  });
  assert.throws(() => verifyAirwallexEvent(Buffer.from(JSON.stringify(event)), headers, { env, now }),
    { status: 401 });
  assert.throws(() => verifyAirwallexEvent(raw, headers, { env, now: now + 300001 }), { status: 401 });
  assert.throws(() => verifyAirwallexEvent(raw, headers, {
    env: { ...env, AIRWALLEX_ACCOUNT_ID: 'other' }, now,
  }), { status: 403 });
});

