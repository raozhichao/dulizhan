const KEY = 'formline-consent';
function readConsent() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); }
  catch { return null; }
}
function writeConsent(marketing) {
  localStorage.setItem(KEY, JSON.stringify({ necessary:true, marketing: marketing === true, analytics: marketing === true }));
}
function likelyEuUk() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  return zone === 'GB' || zone === 'GMT' || zone.startsWith('Europe/');
}
function bannerCopy() {
  return likelyEuUk()
    ? 'You appear to be in the EU or the UK. Marketing and analytics storage stays off until you opt in. We do not load Meta, Google, TikTok or a tag manager before that.'
    : 'Marketing and analytics storage stays off unless you allow it. We do not load Meta, Google, TikTok or a tag manager before that.';
}
let banner;
function closeBanner() { banner?.remove(); banner = undefined; }
function openBanner() {
  closeBanner();
  banner = document.createElement('div');
  banner.className = 'consent';
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-label', 'Privacy choices');
  banner.innerHTML = '<p>'+bannerCopy()+'</p><div class="row"><button class="button" type="button" data-consent="no">Reject marketing</button>'+
    '<button class="button secondary" type="button" data-consent="yes">Allow marketing</button></div>';
  banner.addEventListener('click', (event) => {
    const choice = event.target.closest('[data-consent]')?.dataset.consent;
    if (!choice) return;
    writeConsent(choice === 'yes');
    closeBanner();
  });
  document.body.append(banner);
}
export function mountConsent() {
  document.getElementById('privacy-choices')?.addEventListener('click', openBanner);
  if (!readConsent()) openBanner();
}
const fired = new Set();
function remember(id) {
  const key = 'formline-purchase-'+id;
  if (sessionStorage.getItem(key)) return false;
  sessionStorage.setItem(key, '1');
  return true;
}
function addScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Tag failed to load'));
    document.head.append(script);
  });
}
async function loadMeta(id, purchase) {
  if (!window.fbq) {
    const queue = function () { queue.callMethod ? queue.callMethod.apply(queue, arguments) : queue.queue.push(arguments); };
    queue.queue = [];
    queue.loaded = true;
    window.fbq = queue;
    await addScript('https://connect.facebook.net/en_US/fbevents.js');
  }
  window.fbq('init', id);
  window.fbq('track', 'Purchase', { value: purchase.value, currency: purchase.currency }, { eventID: purchase.eventId });
}
async function loadGoogle(id, purchase) {
  if (!window.gtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    await addScript('https://www.googletagmanager.com/gtag/js?id='+encodeURIComponent(id));
  }
  window.gtag('config', id, { send_page_view: false });
  window.gtag('event', 'purchase', {
    transaction_id: purchase.eventId,
    value: purchase.value,
    currency: purchase.currency,
    send_to: id
  });
}
async function loadTikTok(id, purchase) {
  if (!window.ttq) {
    const ttq = window.ttq = [];
    ttq.methods = ['track','page','identify','instances','debug','on','off','once','ready','alias','group','enableCookie','disableCookie'];
    ttq.setAndDefer = (obj, method) => { obj[method] = function () { obj.push([method].concat([].slice.call(arguments, 0))); }; };
    for (const method of ttq.methods) ttq.setAndDefer(ttq, method);
    await addScript('https://analytics.tiktok.com/i18n/pixel/events.js');
  }
  window.ttq.load(id);
  window.ttq.track('Purchase', { value: purchase.value, currency: purchase.currency, event_id: purchase.eventId });
}
export function trackPurchase(purchase) {
  if (!purchase?.transactionId || purchase.livemode !== true) return;
  if (readConsent()?.marketing !== true) return;
  const ids = window.__formlinePixels || {};
  if (!ids.meta && !ids.google && !ids.tiktok) return;
  if (fired.has(purchase.transactionId) || !remember(purchase.transactionId)) return;
  fired.add(purchase.transactionId);
  const payload = { value: Number(purchase.value), currency: String(purchase.currency || 'USD').toUpperCase(), eventId: purchase.transactionId };
  if (ids.meta) loadMeta(ids.meta, payload).catch(() => {});
  if (ids.google) loadGoogle(ids.google, payload).catch(() => {});
  if (ids.tiktok) loadTikTok(ids.tiktok, payload).catch(() => {});
}
if (document.body?.dataset.consent === 'page') mountConsent();
