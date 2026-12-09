import { products, washes, logos, tiers, destinations, offers, estimate, swatchGroups, swatchCount } from './catalog.js';
import { quoteCheckout, shippingTable } from './shipping.js';
import { trackPurchase } from './consent.js';
const $ = selector => document.querySelector(selector);
const format = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const regions = new Intl.DisplayNames(['en'],{type:'region'});
const price = cents => format.format(cents/100);
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const options = data => Object.entries(data).map(([id,text])=>'<option value="'+escape(id)+'">'+escape(text)+'</option>').join('');
let mode = 'mock';
let checkoutConfig = {};
let pricebook = null;
let selection;
let workspace;
let reload;
const builder = $('#builder');
const orderKey = id => localStorage.getItem('store-order-'+id);
const currencyRange = e => price(e.min)+' – '+price(e.max);
function updateQuote() {
  selection = Object.fromEntries(new FormData(builder).entries());
  const e=estimate(selection,pricebook);
  const available=e.min!==null;
  $('#quote-price').textContent=available?currencyRange(e):'Quote on request';
  $('#quote-summary').textContent=e.summary;
  $('[data-buy="sample"]').hidden=!available;
  $('#sample-checkout-note').hidden=!available;
  $('#request-config-quote').hidden=available;
}
function setStyle(style) {
  const product=products.find(p=>p.id===style);
  builder.elements.style.value=product.id;
  builder.elements.gsm.innerHTML=options(Object.fromEntries(product.weights.map(w=>[w,w+' GSM'])));
  builder.elements.gsm.value=String(product.standard);
  updateQuote();
}
async function request(path, body, key) {
  const headers=body?{'Content-Type':'application/json'}:{};
  if (key) headers['X-Order-Key']=key;
  const response = await fetch(path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
  const result=await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
function marketingConsent() {
  try { return JSON.parse(localStorage.getItem('formline-consent') || '{}').marketing === true ? 'yes' : 'no'; }
  catch { return 'no'; }
}
function shipChoices(kind) {
  const table = shippingTable(checkoutConfig.quoteEnv || {});
  let codes = Object.keys(table);
  if (kind === 'swatch') {
    const open = new Set(Array.isArray(checkoutConfig.swatchCountries) ? checkoutConfig.swatchCountries : destinations);
    codes = codes.filter(code => open.has(code));
  }
  return codes.sort();
}
function fillCountries(select, kind) {
  const current = select.value;
  select.innerHTML = '<option value="">Choose a destination</option>'+
    shipChoices(kind).map(code => '<option value="'+code+'">'+escape(regions.of(code))+'</option>').join('');
  if ([...select.options].some(option => option.value === current)) select.value = current;
}
function describeShip(kind) {
  const select = kind === 'sample' ? $('#sample-country') : $('#swatch-country');
  const ship = kind === 'sample' ? $('#sample-ship') : $('#swatch-ship');
  const tax = kind === 'sample' ? $('#sample-tax') : $('#swatch-tax');
  const button = document.querySelector('[data-buy="'+kind+'"]');
  if (!select || !ship || !button) return;
  if (!select.value) {
    ship.textContent = 'Choose a destination to see shipping and the total. Shipping is not included in the price.';
    if (tax) tax.textContent = '';
    button.disabled = false;
    return;
  }
  const quote = quoteCheckout(kind, select.value, offers[kind].cents, checkoutConfig.quoteEnv || {});
  if (!quote.ok) {
    ship.textContent = quote.error;
    if (tax) tax.textContent = '';
    button.disabled = true;
    return;
  }
  button.disabled = false;
  const vat = quote.inclusive ? ' The total includes VAT.' : '';
  ship.textContent = 'Goods '+price(quote.goodsCents)+' + shipping '+price(quote.shippingCents)+' + tax '+price(quote.taxCents)+' = '+price(quote.totalCents)+'.'+vat;
  if (tax) tax.textContent = quote.note;
}
async function newCheckout(kind,configuration,key,extra={}) {
  const attempt='store-attempt-'+kind+'-'+JSON.stringify(configuration);
  if (!key) key=sessionStorage.getItem(attempt) || crypto.randomUUID();
  sessionStorage.setItem(attempt,key);
  const result=await request('/api/store/checkout',{kind,configuration,key,marketingConsent:marketingConsent(),...extra});
  localStorage.setItem('store-order-'+result.id,key);
  localStorage.setItem('store-last-order',result.id);
  sessionStorage.removeItem(attempt);
  $('#last-order').hidden=false;
  location.assign(result.checkoutUrl);
}
function currentOrder() { return location.hash.split('/')[1]; }
function loadGalleryNearViewport() {
  const gallery=document.querySelectorAll('.product-image,.texture');
  if (!('IntersectionObserver' in window)) {
    for (const item of gallery) item.classList.add('image-ready');
    return;
  }
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('image-ready');
      observer.unobserve(entry.target);
    }
  },{rootMargin:'320px'});
  for (const item of gallery) observer.observe(item);
}
export function initializeStore(config, target, render) {
  mode=config.storeMode || 'mock';
  pricebook=config.pricebook || null;
  checkoutConfig=config;
  workspace=target;
  reload=render;
  builder.elements.style.innerHTML=options(Object.fromEntries(products.map(p=>[p.id,p.name])));
  builder.elements.wash.innerHTML=options(Object.fromEntries(Object.entries(washes).map(([k,v])=>[k,v.name])));
  builder.elements.logo.innerHTML=options(Object.fromEntries(Object.entries(logos).map(([k,v])=>[k,v.name])));
  builder.elements.qty.innerHTML=options(Object.fromEntries(Object.entries(tiers).map(([k,v])=>[k,v.name])));
  builder.elements.qty.value='300';
  setStyle('hoodie');
  builder.addEventListener('change',event=>event.target.name==='style'?setStyle(event.target.value):updateQuote());
  builder.addEventListener('submit',event=>event.preventDefault());
  $('#silhouettes').innerHTML=products.map((p,i)=>'<article class="silhouette">'+
    '<div class="product-image tile-'+i+'" role="img" aria-label="'+escape(p.name)+' illustration"></div>'+
    '<div class="silhouette-body"><p class="eyebrow">'+p.number+' / CORE FIT</p><h3>'+escape(p.name)+'</h3>'+
    '<p>'+escape(p.fit)+'</p><p class="spec">Target weight options '+p.weights.join(' / ')+' GSM · '+escape(p.fabric)+'</p>'+
    '<p class="spec">'+escape(p.finish)+'</p>'+
    '<a href="#build" class="plain-link" data-style="'+p.id+'">Configure this fit</a></div></article>').join('');
  loadGalleryNearViewport();
  for (const node of document.querySelectorAll('.checkout-note')) {
    node.textContent = mode==='mock'
      ? 'Card checkout is disabled on this server.'
      : mode==='test'
        ? 'Stripe test mode. Shipping is charged separately. No live charge.'
        : 'Secure checkout with Stripe. Shipping is charged separately.';
  }
  fillCountries($('#sample-country'), 'sample');
  fillCountries($('#swatch-country'), 'swatch');
  $('#sample-country').addEventListener('change', () => describeShip('sample'));
  $('#swatch-country').addEventListener('change', () => describeShip('swatch'));
  describeShip('sample');
  describeShip('swatch');
  const swatchCountries = shipChoices('swatch');
  const swatchButton=$('[data-buy="swatch"]');
  const shippingNote=$('.swatch-price span');
  shippingNote.textContent='Shipping is charged separately. DHL is not included.';
  if (swatchCountries.length) $('#ship-countries').textContent=swatchCountries.map(c=>regions.of(c)).join(', ')+'. Online checkout uses a recorded shipping rate. It is not free.';
  else {
    $('#ship-countries').textContent='Contact us to confirm availability for your destination. We do not offer free shipping.';
    shippingNote.textContent='Shipping is not offered online for this server yet.';
    swatchButton.hidden=true;
    $('#swatch-country').closest('label').hidden=true;
    $('#swatch-ship').hidden=true;
    const inquiry=document.createElement('a');
    inquiry.className='button';
    inquiry.href='#quote';
    inquiry.dataset.category=offers.swatch.name;
    inquiry.textContent='Ask about swatch shipping';
    swatchButton.after(inquiry);
  }
  $('#swatch-count').textContent=String(swatchCount);
  $('#swatch-contents').innerHTML=swatchGroups.map(group=>'<p><strong>'+escape(group.name)+'</strong></p><ul>'+
    group.samples.map(sample=>'<li>'+escape(sample)+'</li>').join('')+'</ul>').join('');
  $('#last-order').hidden=!localStorage.getItem('store-last-order');
  $('#last-order').addEventListener('click',()=>{location.hash='order/'+localStorage.getItem('store-last-order');});
  $('#site').addEventListener('click',async event=>{
    const style=event.target.closest('[data-style]');
    if (style) setStyle(style.dataset.style);
    if (event.target.closest('#request-config-quote')) {
      const e=estimate(selection,pricebook);
      const inquiry=$('#inquiry');
      inquiry.elements.category.value=products.find(p=>p.id===e.style).name;
      inquiry.elements.service.value='ODM';
      const tier={50:'Under 100 pcs',100:'100–299 pcs',300:'300–999 pcs',500:'300–999 pcs'};
      inquiry.elements.quantity.value=tier[e.qty];
      const line='Configuration: '+e.summary;
      if (!inquiry.elements.brief.value.includes(line)) {
        inquiry.elements.brief.value=[line,inquiry.elements.brief.value].filter(Boolean).join('\n\n');
      }
    }
    const button=event.target.closest('[data-buy]');
    if (!button) return;
    const error=button.parentElement.querySelector('.store-error');
    error.textContent='';
    button.disabled=true;
    try {
      const kind=button.dataset.buy;
      const country=(kind==='sample'?$('#sample-country'):$('#swatch-country')).value;
      if (!country) throw new Error('Choose a shipping destination.');
      if (kind==='sample' && !$('#sample-withdrawal').checked) throw new Error('Confirm the custom-sample withdrawal notice before payment.');
      await newCheckout(kind, kind==='sample'?selection:null, null, {country, ...(kind==='sample'?{withdrawal:'yes'}:{})});
    }
    catch (err) { error.textContent=err.message; }
    finally { button.disabled=false; }
  });
  workspace.addEventListener('submit',async event=>{
    const form=event.target.closest('[data-store-simulate]');
    if (!form) return;
    event.preventDefault();
    const error=$('#receipt-error');
    const button=form.querySelector('button[type=submit]');
    button.disabled=true;
    try {
      await request('/api/store/orders/'+currentOrder()+'/simulate',Object.fromEntries(new FormData(form).entries()),orderKey(currentOrder()));
      await reload();
    } catch(err) { error.textContent=err.message; }
    finally { button.disabled=false; }
  });
  workspace.addEventListener('click',async event=>{
    const button=event.target.closest('[data-receipt-action]');
    if (!button) return;
    if (button.dataset.receiptAction==='refresh') return reload();
    button.disabled=true;
    try {
      const id=currentOrder();
      const key=orderKey(id);
      const order=await request('/api/store/orders/'+id,null,key);
      await newCheckout(order.kind,order.configuration,button.dataset.receiptAction==='restart' ? undefined : key,
        order.country ? {country:order.country, ...(order.kind==='sample'?{withdrawal:'yes'}:{})} : {});
    } catch(err) { $('#receipt-error').textContent=err.message; }
    finally { button.disabled=false; }
  });
}
export async function renderStoreOrder(id) {
  if (!/^FORM-[A-F0-9]{16}$/.test(id || '') || !orderKey(id)) {
    return '<section class="receipt"><h1>Open your receipt</h1><p>Return from the browser used to place the order.</p><a class="plain-link" href="#home">Back to Formline</a></section>';
  }
  const order=await request('/api/store/orders/'+id,null,orderKey(id));
  if (order.mode==='live' && ['paid','shipped'].includes(order.status)) {
    try { trackPurchase((await request('/api/store/orders/'+id+'/purchase', null, orderKey(id))).purchase); }
    catch { /* The receipt still renders when the purchase report is unavailable. */ }
  }
  const name=offers[order.kind].name;
  const statuses={pending:'Payment pending',paid:'Paid',shipped:'Shipped',expired:'Checkout expired',
    failed:'Payment failed',refunded:'Refunded',partially_refunded:'Partial refund'};
  const product=order.configuration;
  let next;
  if (order.refunded) {
    next='<p>'+price(order.refunded)+' was refunded. Contact the studio to review any remaining fulfilment or credit.</p>'+
      (order.projectToken?'<a class="button" href="#buyer/'+escape(order.projectToken)+'">Open your sample project</a>':'');
  } else if (['failed','expired'].includes(order.status)) {
    next='<p>You can continue with a new Stripe checkout using the same selections.</p>'+
      '<button class="button" type="button" data-receipt-action="restart">Start a new checkout</button>';
  } else if (order.status==='paid' && order.projectToken) {
    next='<p>Project number · '+escape(order.projectNumber)+'</p><p>Add your artwork or tech pack and review the sample in your private project.</p>'+
      '<a class="button" href="#buyer/'+escape(order.projectToken)+'">Open your sample project</a>';
  } else if (['paid','shipped'].includes(order.status)) {
    next=order.tracking?'<p>DHL tracking · '+escape(order.tracking)+'</p>':
      '<p>Your swatch box is queued for fulfilment. Check this receipt for DHL tracking.</p>';
  } else if (order.mode==='mock') {
    next='<p>This server is not charging cards. A live Stripe checkout is required before a customer can pay.</p>';
  } else {
    next='<p>Payment confirmation is pending. If you already paid, refresh after Stripe confirms. If you cancelled checkout, resume it here.</p>'+
      '<div class="row"><button class="button" type="button" data-receipt-action="refresh">Refresh status</button>'+
      '<button class="button secondary" type="button" data-receipt-action="resume">Resume Stripe Checkout</button></div>';
  }
  return '<section class="receipt"><p class="eyebrow">'+escape(order.id)+'</p><h1>'+escape(name)+'</h1>'+
    '<div class="panel"><h2>'+price(order.amount)+' USD · '+escape(statuses[order.status])+'</h2>'+
    (product?'<p>'+escape(product.summary)+'</p><p>Indicative bulk price · '+currencyRange(product)+' per piece. That range is not the amount charged.</p>':
      '<p>'+swatchCount+' fabric and wash references. Shipping is charged separately.</p>')+
    ((order.shipping||order.tax)?'<p>Goods '+price(order.amount)+' · Shipping '+price(order.shipping||0)+' · Tax '+price(order.tax||0)+' · Total '+price(order.amount+(order.shipping||0)+(order.tax||0))+'</p>':'')+
    next+'<p class="error" id="receipt-error" role="alert"></p></div>'+
    '<a class="plain-link" href="#home">Back to Formline</a></section>';
}

