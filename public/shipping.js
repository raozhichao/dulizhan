// Recorded 2026-11-25 DHL Express Worldwide public base rate, 0.5 kg non-document.
// Mainland China: US $75.27, UK/Germany $95.70. Hong Kong: US $83.46, UK/Germany $111.03.
// Fuel and remote-area surcharges are not in that record. Checkout charges this base
// separately. OEM_SHIPPING_RATES replaces the table with integer USD cents when set.
export const EU_UK = ['AT','BE','DK','FI','FR','DE','IE','IT','LU','NL','PT','ES','SE','GB'];
export const DHL_HALF_KG_CENTS = {
  CN: { US: 7527, GB: 9570, DE: 9570 },
  HK: { US: 8346, GB: 11103, DE: 11103 }
};
export const SHIPPING_RECORD_DATE = '2026-11-25';

export function shipOrigin(env = {}) {
  const raw = String(env.OEM_SHIP_ORIGIN || env.OEM_PRODUCTION_LOCATION || '');
  if (/^(HK|Hong Kong)$/i.test(raw.trim()) || /hong\s*kong|香港/i.test(raw)) return 'HK';
  return 'CN';
}
function parsePairs(value, max) {
  const out = {};
  for (const part of String(value || '').split(/[\s,]+/)) {
    if (!part) continue;
    const match = /^([A-Za-z]{2})=(\d+(?:\.\d+)?)$/.exec(part);
    if (!match) continue;
    const amount = Number(match[2]);
    if (!Number.isFinite(amount) || amount < 0 || amount > max) continue;
    out[match[1].toUpperCase()] = amount;
  }
  return out;
}
export function shippingTable(env = {}) {
  const custom = {};
  for (const [country, amount] of Object.entries(parsePairs(env.OEM_SHIPPING_RATES, 100000000))) {
    if (Number.isInteger(amount)) custom[country] = amount;
  }
  if (Object.keys(custom).length) return custom;
  return { ...DHL_HALF_KG_CENTS[shipOrigin(env)] };
}
export function taxRateTable(env = {}) {
  const rates = {};
  for (const [country, percent] of Object.entries(parsePairs(env.OEM_TAX_RATES, 100))) {
    if (percent <= 100) rates[country] = percent;
  }
  return rates;
}
export function quoteCheckout(kind, country, goodsCents, env = {}) {
  const code = String(country || '').toUpperCase();
  const table = shippingTable(env);
  if (!code || !Object.hasOwn(table, code)) {
    return { ok:false, error:'No recorded shipping rate for that destination. Shipping is charged separately. Online checkout is only open where a rate is on file.' };
  }
  const shippingCents = table[code];
  const rates = taxRateTable(env);
  const euuk = EU_UK.includes(code);
  if (euuk && !Object.hasOwn(rates, code)) {
    return { ok:false, shippingCents, error:'VAT is not included. Checkout for this destination stays closed until a VAT percent is set, so the total before payment can include it. No tax vendor is called.' };
  }
  const rate = Object.hasOwn(rates, code) ? rates[code] : null;
  const taxCents = rate == null ? 0 : Math.round((goodsCents + shippingCents) * rate / 100);
  const note = euuk
    ? 'Includes VAT at '+rate+'%.'
    : rate == null
      ? 'Sales tax is not included and is not collected on this order. No destination rate is configured. No tax vendor is called.'
      : 'Destination tax at '+rate+'% is added from the configured rate. No tax vendor is called.';
  return {
    ok:true, country:code, goodsCents, shippingCents, taxCents, rate,
    totalCents: goodsCents + shippingCents + taxCents, inclusive: euuk, note, kind
  };
}
