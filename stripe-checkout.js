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
  const pinned = String(order.ship_country || order.shipCountry || '').toUpperCase();
  const allowed = pinned ? [pinned] : countries;
  const shippingCents = Number(order.shipping_cents || order.shippingCents || 0);
  const taxCents = Number(order.tax_cents || order.taxCents || 0);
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
      'Custom garment sampling. Up to USD 299 may be credited on a qualifying 50+ piece bulk order of the same silhouette. Shipping is a separate line.' :
      swatchCount+' fabric and wash swatches. Shipping is charged separately.',
    'line_items[0][quantity]':'1',
    success_url:destination,
    cancel_url:destination,
    expires_at:String(Math.floor(Date.parse(order.created)/1000)+86400)
  });
  let line = 1;
  if (shippingCents > 0) {
    data.set('line_items['+line+'][price_data][currency]','usd');
    data.set('line_items['+line+'][price_data][unit_amount]',String(shippingCents));
    data.set('line_items['+line+'][price_data][product_data][name]','Shipping');
    data.set('line_items['+line+'][price_data][product_data][description]','Charged separately. Recorded 0.5 kg DHL Express public base rate for the selected destination.');
    data.set('line_items['+line+'][quantity]','1');
    line += 1;
  }
  if (taxCents > 0) {
    const euuk = ['AT','BE','DK','FI','FR','DE','IE','IT','LU','NL','PT','ES','SE','GB'].includes(pinned);
    data.set('line_items['+line+'][price_data][currency]','usd');
    data.set('line_items['+line+'][price_data][unit_amount]',String(taxCents));
    data.set('line_items['+line+'][price_data][product_data][name]', euuk ? 'VAT' : 'Tax');
    data.set('line_items['+line+'][price_data][product_data][description]','Configured destination rate. Not a tax-vendor calculation.');
    data.set('line_items['+line+'][quantity]','1');
  }
  allowed.forEach((country,i)=>data.set('shipping_address_collection[allowed_countries]['+i+']',country));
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

