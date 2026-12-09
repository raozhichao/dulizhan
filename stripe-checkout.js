import { createHmac, timingSafeEqual } from 'node:crypto';
import { destinations, offers, swatchCount } from './public/catalog.js';

const fail = (message,status=400) => Object.assign(new Error(message),{status});
export function stripeMode(env=process.env) {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) return 'mock';
  if (env.STRIPE_SECRET_KEY.startsWith('sk_test_')) return 'test';
  if (env.STRIPE_SECRET_KEY.startsWith('sk_live_') && env.STRIPE_LIVE === 'true') return 'live';
  return 'mock';
}
export function shippingCountries(kind, env=process.env) {
  if (kind!=='swatch' || stripeMode(env)!=='live') return destinations;
  const enabled=new Set(String(env.OEM_SWATCH_DHL_COUNTRIES || '').toUpperCase().split(/[\s,]+/));
  return destinations.filter(country=>enabled.has(country));
}

export async function createStripeCheckout(order, origin, { env=process.env, fetchImpl=fetch }={}) {
  if (stripeMode(env) === 'mock') throw fail('Stripe Checkout is not configured.',503);
  const countries=shippingCountries(order.kind,env);
  if (!countries.length) throw fail('Swatch shipping is not available for online checkout yet.',409);
  const destination = origin+'/#order/'+order.id;
  const offer = offers[order.kind];
  const data = new URLSearchParams({
    mode:'payment',
    'payment_method_types[0]':'card',
    'adaptive_pricing[enabled]':'false',
    client_reference_id:order.id,
    'metadata[store_order_id]':order.id,
    'payment_intent_data[metadata][store_order_id]':order.id,
    'line_items[0][price_data][currency]':'usd',
    'line_items[0][price_data][unit_amount]':String(order.amount),
    'line_items[0][price_data][product_data][name]':offer.name,
    'line_items[0][price_data][product_data][description]':order.kind==='sample' ?
      'Custom garment sampling. Apply up to USD 299 to a qualifying bulk order.' :
      swatchCount+' fabric and wash swatches. DHL shipping included to eligible destinations.',
    'line_items[0][quantity]':'1',
    success_url:destination,
    cancel_url:destination,
    expires_at:String(Math.floor(Date.parse(order.created)/1000)+86400)
  });
  countries.forEach((country,i)=>data.set('shipping_address_collection[allowed_countries]['+i+']',country));
  if (order.kind==='swatch') {
    data.set('shipping_options[0][shipping_rate_data][type]','fixed_amount');
    data.set('shipping_options[0][shipping_rate_data][fixed_amount][amount]','0');
    data.set('shipping_options[0][shipping_rate_data][fixed_amount][currency]','usd');
    data.set('shipping_options[0][shipping_rate_data][display_name]','DHL shipping included');
  }
  let response, payload;
  try {
    response=await fetchImpl('https://api.stripe.com/v1/checkout/sessions',{
      method:'POST', headers:{Authorization:'Bearer '+env.STRIPE_SECRET_KEY,'content-type':'application/x-www-form-urlencoded',
        'Stripe-Version':'2026-11-18.endive','Idempotency-Key':'store-'+order.id},
      body:data, signal:AbortSignal.timeout(12000),redirect:'error'
    });
    payload=await response.json();
  } catch { throw fail('Could not reach Stripe Checkout. Try again from the same project.',502); }
  const url=URL.parse(payload?.url);
  if (!response.ok || !url || url.protocol!=='https:' || url.hostname!=='checkout.stripe.com' ||
      !/^cs_(test|live)_/.test(payload.id || '')) throw fail('Stripe did not open a hosted checkout. Check the account configuration.',502);
  return {providerId:payload.id,url:url.href};
}

export function verifyStripeCheckout(raw, signature, {env=process.env,now=Date.now()}={}) {
  const parts = String(signature || '').split(',').map(p=>p.trim());
  const stamp = parts.find(p=>/^t=\d+$/.test(p))?.slice(2);
  const candidates = parts.filter(p=>/^v1=[a-f\d]{64}$/i.test(p)).map(p=>Buffer.from(p.slice(3),'hex'));
  if (!env.STRIPE_WEBHOOK_SECRET || !stamp || Math.abs(now/1000-Number(stamp))>300 || !candidates.length) {
    throw fail('Invalid Stripe signature or timestamp.');
  }
  const digest = createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(stamp+'.').update(raw).digest();
  if (!candidates.some(candidate=>timingSafeEqual(digest,candidate))) throw fail('Invalid Stripe signature.');
  let event;
  try { event=JSON.parse(raw); } catch { throw fail('Invalid Stripe payload.'); }
  if (typeof event?.id!=='string' || event.livemode !== (stripeMode(env)==='live')) throw fail('Unexpected Stripe event mode.');
  return event;
}

