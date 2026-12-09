import { initializeStore, renderStoreOrder } from './store.js';
import { sampleSizes } from './catalog.js';
import { trackForm, renderTrackedProject } from './track.js';
import { mountConsent } from './consent.js';

const $ = (selector) => document.querySelector(selector);
const workspace = $('#workspace');
const form = $('#inquiry');
let config = { paymentMode:'mock', company:{} };
let code = sessionStorage.getItem('staff-code') || '';
let role = sessionStorage.getItem('staff-role') || 'sales';
let message = '';
const states = {
  inquiry:['Inquiry received','The team will review your brief and prepare a sample quote.'],
  sample_quote:['Sample quote ready','Review the scope and confirm the quote to open your sample invoice.'],
  sample_due:['Sample payment due','Pay the sample invoice to start pattern or sample work.'],
  sampling:['Sample in development','We will share a new version or dispatch reference for review.'],
  sample_review:['Sample ready for review','Approve this version or send changes to the sample team.'],
  sample_approved:['Sample approved','Close the sample project or continue to a production quote.'],
  sample_complete:['Sample project closed','You can reopen the project if you decide to request production.'],
  bulk_quote:['Production quote ready','Review the proposed quantity, terms and payment schedule.'],
  deposit_due:['Production deposit due','Bulk payment is not collected on this page. Your project contact will confirm how the deposit is arranged.'],
  production:['In production','The production team will record the QC outcome.'],
  balance_due:['Final balance due','Review the QC record and settle the remaining balance.'],
  ready:['Ready to release','The project owner will release shipment after checking the project.'],
  shipped:['Shipped','Check your tracking reference and confirm delivery when it arrives.'],
  complete:['Delivered','Your project is complete.']
};
const stages = {sample:'Sample fee',deposit:'Production deposit',balance:'Final balance'};
const billStatus = {due:'Payment due',reported:'Awaiting verification',paid:'Paid',void:'Superseded'};
const roleLabels = {sales:'销售',ops:'跟单 / 质检',finance:'财务',owner:'负责人 / 放货'};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (cents,currency) => new Intl.NumberFormat('en',{style:'currency',currency,currencyDisplay:'code'}).format(cents/100);
const when = (date) => new Intl.DateTimeFormat('en',{dateStyle:'medium',timeStyle:'short'}).format(new Date(date));
const hidden = (name,value) => '<input type="hidden" name="'+esc(name)+'" value="'+esc(value)+'">';
function input(label,name,value='',options={}) {
  const { type='text', optional=false, multiline=false } = options;
  return '<label>'+esc(label)+(multiline
    ? '<textarea name="'+name+'" '+(optional?'':'required')+'>'+esc(value)+'</textarea>'
    : '<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+(optional?'':'required')+'>')+'</label>';
}
function select(label,name,options,selected) {
  return '<label>'+esc(label)+'<select name="'+name+'">'+Object.entries(options)
    .map(([key,value]) => '<option value="'+esc(key)+'" '+(key===selected?'selected':'')+'>'+esc(value)+'</option>').join('')+'</select></label>';
}
const currencies = {USD:'USD',HKD:'HKD',EUR:'EUR'};
const yn = {no:'No',yes:'Yes'};
function act(action,label,fields='',payload={},secondary=false) {
  return '<form class="action-form '+(!fields?'inline-action':'')+'" data-action="'+action+'">'+fields+
    Object.entries(payload).map(([key,value])=>hidden(key,value)).join('')+
    '<div class="row"><button class="button '+(secondary?'secondary':'')+'" type="submit">'+esc(label)+'</button></div></form>';
}
async function api(path,body,staff=false) {
  const headers = {};
  if (body) headers['Content-Type']='application/json';
  if (staff) { headers.Authorization='Bearer '+code; headers['X-OEM-Role']=role; }
  const response = await fetch(path,{headers,method:body?'POST':'GET',body:body ? JSON.stringify(body) : undefined});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error),{status:response.status});
  return result;
}
function syncConfig() {
  const company = config.company || {};
  const facts = $('#company-facts');
  if (facts) {
    const rows = [];
    const named = [company.name, company.chineseName].filter(Boolean).join(' · ');
    if (named) rows.push(['Legal name', named]);
    if (company.brn) rows.push(['Business registration number', company.brn]);
    if (company.address) rows.push(['Registered address', company.address]);
    if (company.production || company.factory) rows.push(['Sampling and production', [company.production, company.factory].filter(Boolean).join(' · ')]);
    facts.innerHTML = rows.length
      ? rows.map(([label, value]) => '<dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd>').join('')
      : '<p>Legal name, registration number and address are not published yet.</p>';
  }
  const footer = $('#footer-seller');
  if (footer) {
    const bits = [company.name, company.brn && 'BRN '+company.brn, company.address].filter(Boolean);
    footer.textContent = bits.length ? bits.join(' · ') : 'Legal seller details are published here after the contracting company is confirmed.';
  }
  const email=company.email?.trim();
  const reply=config.replyWithin || '';
  if (email && /^[^\s@?&#<>]+@[^\s@?&#<>]+\.[^\s@?&#<>]+$/.test(email)) {
    for (const link of document.querySelectorAll('[data-contact-email]')) {
      link.href='mailto:'+email;
      link.textContent=email;
      const row=link.closest('[data-contact-row]');
      if (row) row.hidden=false;
    }
    for (const node of document.querySelectorAll('[data-reply-time]')) node.textContent=reply;
  }
}
function rolePicker() {
  return select('当前角色','role',roleLabels,role).replace('<select ','<select id="role-picker" ');
}
function login(error='') {
  return '<div class="panel login"><h2>Staff sign in</h2><p>Enter the workbench access code from the server log.</p>'+
    '<form id="staff-login" class="action-form">'+input('工作台访问码','code','',{type:'password'})+
    select('角色','role',roleLabels,role)+'<div><button class="button">打开工作台</button></div>'+
    '<p class="error" role="alert">'+esc(error)+'</p></form></div>';
}
function rates(count,total) { return total ? Math.round(count/total*100)+'%' : '—'; }
function storeOrders(orders) {
  if (!orders?.length) return '';
  const status={shipped:'已发货',paid:'已付款',refunded:'已退款',partially_refunded:'部分退款'};
  return '<section class="panel"><h2>样衣包和样卡盒订单</h2>'+orders.map(o=>{
    const shipping=o.delivery;
    const address=shipping?.address ? JSON.parse(shipping.address) : null;
    const displayAddress=address ? ['line1','line2','city','state','postal_code'].map(k=>address[k]).filter(Boolean).join(', ') : 'No street address stored';
    return '<div class="bill"><strong>'+esc(o.id)+'</strong> · '+(o.kind==='sample'?'样衣包':'样卡盒')+
      ' · '+fmt(o.amount,'USD')+' · '+esc(status[o.status] || o.status)+
      (o.refunded?' · 已退 '+fmt(o.refunded,'USD'):'')+'<p>'+esc(shipping?.name)+
      ' · '+esc(shipping?.email)+' · '+esc(shipping?.country)+'<br>'+esc(displayAddress)+'</p>'+
      (o.project?'<a href="#staff/'+esc(o.project)+'">打开样衣项目</a>':'')+
      (o.tracking?'<p>DHL · '+esc(o.tracking)+'</p>':'')+
      (o.kind==='swatch'&&o.status==='paid'&&role==='owner'?
        act('store_ship','登记 DHL 发货',input('DHL 运单号','tracking'),{order:o.id}):'')+'</div>';
  }).join('')+'</section>';
}
function list(data) {
  const priority = p => p.bills.some(b=>b.status==='reported') ? 0 :
    ({inquiry:1,sample_review:2,balance_due:3}[p.state] ?? 4);
  return '<div class="workspace-head"><div><p class="eyebrow">PROJECT WORKBENCH</p><h1>项目工作台</h1>'+
    '<p>Switch role to quote, follow production, reconcile a payment or release a shipment.</p></div><div class="row">'+rolePicker()+
    (config.allowDemo?'<button class="button secondary" type="button" id="seed">添加示例项目</button>':'')+
    '<button class="plain-link" type="button" id="signout">退出</button></div></div>'+
    '<div class="cards metric-grid">'+Object.entries(data.stats).map(([key,stat])=>
      '<section class="panel"><h2>'+(key==='sample'?'仅打样':'有大货意向')+'</h2><p>询价 '+stat.projects+
      ' · 平均首次报价 '+(stat.averageMinutes===null?'—':stat.averageMinutes+' 分钟')+
      '</p><p>报价到样品付款 '+rates(stat.samplePaid,stat.quoted)+' · 样衣确认到大货 '+rates(stat.bulkConverted,stat.approved)+'</p></section>').join('')+
    '</div>'+storeOrders(data.orders)+'<div class="project-list">'+(data.projects.length ? [...data.projects].sort((a,b)=>priority(a)-priority(b)).map(p=>
      '<a href="#staff/'+esc(p.id)+'"><strong>'+esc(p.buyer.company)+'</strong><span>'+esc(p.id)+' · '+esc(states[p.state][0])+
      (p.bills.some(b=>b.status==='reported')?' · 转账待核销':'')+(p.paymentHold?' · 收款异常':'')+'</span></a>').join('') :
      '<p>尚无项目。可从官网提交询价。'+(config.allowDemo?' 或添加示例项目。':'')+'</p>')+'</div>';
}

function sampleQuote(q) {
  return '<details class="quote-card" open><summary>Sample quote v'+q.version+' · '+fmt(q.cents,q.currency)+
    (q.accepted?' · Accepted':'')+'</summary>'+sellerDetails()+'<p>'+esc(q.deliverables)+' · '+q.revisions+' included revision(s)</p>'+
    '<p>Pattern ownership · '+esc(q.ownership)+'</p><p>Service '+fmt(q.service,q.currency)+' · Shipping '+fmt(q.shipping,q.currency)+
    ' · Bulk credit '+(q.credit?'Available by agreement':'None')+'</p><p>'+esc(q.terms)+'</p></details>';
}
function sellerDetails() {
  const company=config.company;
  return '<p><strong>Seller and payee</strong> · '+esc(company.name || 'To be confirmed')+
    (company.brn?' · Hong Kong BRN '+esc(company.brn):'')+
    (company.address?'<br>'+esc(company.address):'')+'</p>';
}
function productionQuote(q) {
  const c=q.currency;
  return '<details class="quote-card" open><summary>Production PI v'+q.version+' · '+fmt(q.total-q.sampleCredit,c)+
    (q.accepted?' · Accepted':'')+'</summary>'+sellerDetails()+
    '<p>Style '+esc(q.style)+(q.coreStyle?' · '+esc(q.coreStyle.name):'')+' · Approved sample v'+q.sampleVersion+'<br>'+q.quantity+' units × '+fmt(q.unit,c)+
    ' · Shipping '+fmt(q.shipping,c)+'</p><p>'+esc(q.breakdown)+'<br>'+esc(q.delivery)+'</p>'+
    '<p>Gross '+fmt(q.total,c)+' · Sample credit '+fmt(q.sampleCredit,c)+' · Deposit target '+fmt(q.deposit,c)+'</p><p>'+esc(q.terms)+'</p></details>';
}
function pay(bill,p,staff) {
  const fields = {bill:bill.id};
  if (staff && role==='finance' && bill.hostedPaymentUrl) {
    return '<p>已关联 Airwallex 付款链接。</p><details><summary>核对 Airwallex 到账</summary>'+
      act('confirm_payment_link','记录已核实到账',input('实际金额','amount',(bill.amount/100).toFixed(2))+
        select('实际币种','currency',currencies,bill.currency)+input('Airwallex 交易编号','note'),fields)+
      (bill.status==='due' ? act('revoke_payment_link','移除外部付款入口',
        select('已在 Airwallex 停用链接','disabled',{no:'尚未停用',yes:'已停用'},'no'),fields,true):'')+
      '</details>';
  }
  if (staff && role==='finance' && bill.status==='due' && !bill.intent && !p.paymentHold) {
    return '<details><summary>添加 Airwallex 一次性付款链接</summary><p>在香港公司收款后台创建与本账单金额、币种一致的一次性链接。</p>'+
      act('attach_payment_link','关联付款链接',input('Airwallex 付款链接','url','',{type:'url'}),fields)+'</details>';
  }
  if (staff && role==='finance' && bill.stage!=='sample' && ['reported','void','paid'].includes(bill.status)) {
    return '<details><summary>核对到账流水</summary>'+act('bank_confirm','记录已核实到账',
      input('实际金额','amount',(bill.amount/100).toFixed(2))+select('实际币种','currency',currencies,bill.currency)+
      input('银行流水编号','note'),fields)+(bill.status==='reported'
        ? act('bank_reset','退回付款申报',input('原因','note'),fields,true) : '')+'</details>';
  }
  if (staff || bill.status!=='due' || p.paymentHold) return '';
  if (bill.hostedPaymentUrl) {
    return '<p>Payee · '+esc(config.company.name)+'</p><a class="button" target="_blank" rel="noopener noreferrer" href="'+
      esc(bill.hostedPaymentUrl)+'">Pay this invoice with Airwallex</a><p>Payment appears here after finance verifies the transaction.</p>';
  }
  if (bill.stage==='sample') {
    return '<p>Sample fees placed on the storefront are paid by card before this project opens. This invoice is not a second checkout.</p>';
  }
  return '<p>Bulk production is inquiry only. This page does not take a card payment or a transfer for a bulk invoice.</p>';
}
function salesForm(p,sample,bulk) {
  const st=p.state;
  if (['inquiry','sample_quote','sample_due'].includes(st)) {
    return act('quote_sample',sample?'发布打样报价新版':'发布打样报价',
      input('打样服务金额','amount',sample ? sample.service/100 : '150')+
      select('币种','currency',currencies,sample?.currency || 'USD')+
      input('寄样运费','shipping',sample ? sample.shipping/100 : '0')+
      input('包含改样次数','revisions',sample?.revisions ?? '1',{type:'number'})+
      input('交付物','deliverables',sample?.deliverables || 'Pattern and one physical sample')+
      input('纸样归属','ownership',sample?.ownership || 'Buyer after sample payment')+
      select('允许大货抵扣','credit',yn,sample?.credit?'yes':'no')+
      input('价格、周期、额外修改和取消条款','note',sample?.terms || 'One fit revision included. Extra revisions, freight and duties are quoted before they are charged.',{multiline:true}));
  }
  if (['sample_approved','bulk_quote','deposit_due','production','balance_due','ready'].includes(st)) {
    return act('quote_bulk',bulk?'发布大货报价新版':'发布大货报价',
      input('款号','style',bulk?.style || 'TEE-01')+input('总件数','quantity',bulk?.quantity || '500',{type:'number'})+
      input('单价','unit',bulk ? bulk.unit/100 : '10')+input('运费','shipping',bulk ? bulk.shipping/100 : '0')+
      input('预付款目标','deposit',bulk ? bulk.deposit/100 : '1500')+
      (p.detail.storeOrder?'<p>商城样衣包 · 已打样基型 '+esc(p.detail.configuration?.summary?.split(' · ')[0])+
        '。该基型满 50 件，自动抵扣已付打样费。</p>':
        select('应用打样费抵扣','credit',yn,bulk?.sampleCredit?'yes':'no'))+
      input('颜色 / 尺码 / 数量','breakdown',bulk?.breakdown || 'Navy and chalk · S to XL · 500 units total',{multiline:true})+
      input('交付条款','delivery',bulk?.delivery || 'EXW · agreed production site')+
      input('生产、交期和变更条款','note',bulk?.terms || 'QC before the final balance. Lead time is confirmed on this quote, not on the website.',{multiline:true}));
  }
  return '';
}
function actionPanel(p,staff,sample,bulk,lastSample) {
  const spec=p.detail.sampleSpecs?.at(-1);
  const specVersion={version:spec?.version};
  if (staff) {
    if (role==='sales') return salesForm(p,sample,bulk);
    if (role==='ops' && p.state==='sampling') {
      if (!p.detail.storeOrder) return act('submit_sample','提交样衣版本',input('样衣要点或寄样追踪号','note'));
      if (!spec || spec.reopened) return '<p>等买家提交最新打版规格。</p>';
      return (spec.confirmed?act('submit_sample','提交样衣版本',input('样衣完成说明','note'),specVersion):
        act('confirm_store_spec','确认规格 v'+spec.version,'',specVersion))+
        act('reopen_store_spec','退回补充规格',input('请买家补充的内容','note','',{multiline:true}),specVersion,true);
    }
    if (role==='ops' && p.state==='production') return act('qc','记录质检结果',select('质检结果','outcome',{pass:'通过',fail:'不通过'})+input('质检报告链接、编号或结论','note'));
    if (role==='owner' && p.state==='ready') return act('ship','确认放货',input('承运商','carrier')+input('物流单号','note'));
    return '';
  }
  switch(p.state) {
    case 'sampling': {
      if (!p.detail.storeOrder) return '';
      if (spec?.confirmed && !spec.reopened) return '<p>The studio has confirmed specification v'+spec.version+'. Your sample can now go into development.</p>';
      return (spec?.reopened?'<p><strong>Clarification requested</strong> · '+esc(spec.reason)+'</p>':
        spec?'<p>Your specification is awaiting confirmation. Updates create a new version.</p>':'<p>Choose the size, colour and artwork for your first sample.</p>')+
        act('store_brief','Submit sample specification',
          select('Sample size','size',Object.fromEntries(sampleSizes.map(s=>[s,s])),spec?.size || 'M')+
          input('Sample colour','colour',spec?.colour || '')+
          input('Logo placement or blank','placement',spec?.placement || '')+
          input('Artwork or tech pack link','reference',spec?.reference || p.buyer.reference || '',{type:'url',optional:true})+
          input('Sample instructions','note',spec?.notes || p.detail.artwork || '',{multiline:true}),spec?specVersion:{});
    }
    case 'sample_quote': return act('accept_sample','Accept sample quote','',{version:sample.version});
    case 'sample_review': return '<div class="row">'+act('approve_sample','Approve sample v'+lastSample.version,'',{version:lastSample.version})+'</div>'+
      act('revise_sample','Request a revision',input('Changes to this sample','note','',{multiline:true}),{version:lastSample.version},true);
    case 'sample_approved': return act('close_sample','Close sample-only project','',{},true);
    case 'sample_complete': return act('reopen_sample','Reopen for bulk production');
    case 'bulk_quote': return act('accept_bulk','Accept production quote','',{version:bulk.version});
    case 'shipped': return act('received','Confirm delivery');
    default: return '';
  }
}
function sampleSpecHistory(specs) {
  if (!specs?.length) return '';
  return '<section class="panel"><h2>Sample specifications</h2>'+[...specs].reverse().map((spec,i)=>
    '<details class="quote-card" '+(i===0?'open':'')+'><summary>Specification v'+spec.version+
    (spec.reopened?' · Clarification requested':spec.confirmed?' · Confirmed':' · Awaiting review')+'</summary>'+
    '<p>Size '+esc(spec.size)+' · '+esc(spec.colour)+' · '+esc(spec.placement)+'</p><p>'+esc(spec.notes)+'</p>'+
    (spec.reference?'<p><a href="'+esc(spec.reference)+'" target="_blank" rel="noopener noreferrer">Artwork / tech pack</a></p>':'')+
    (spec.reason?'<p>Studio feedback · '+esc(spec.reason)+'</p>':'')+'</details>').join('')+'</section>';
}
function sampleHistory(project,staff) {
  const samples=project.detail.samples;
  if (!samples?.length) return '';
  const elapsed=(start,end)=>{
    if (!start || !end) return '';
    const hours=Math.max(0,(Date.parse(end)-Date.parse(start))/3600000);
    return hours<1?'< 1 hour':hours<24?Math.round(hours)+' hours':(hours/24).toFixed(1)+' calendar days';
  };
  return '<section class="panel"><h2>Sample reviews &amp; dispatch</h2>'+samples.map((s,i)=>{
    const spec=project.detail.sampleSpecs?.find(entry=>entry.version===s.specVersion);
    const start=samples.slice(0,i).some(entry=>entry.specVersion===s.specVersion) ? null : spec?.confirmed;
    const elapsedSample=elapsed(start,s.submitted);
    const dispatch=s.dispatch;
    const elapsedTransit=elapsed(dispatch?.shipped,dispatch?.received);
    const canDispatch=staff && role==='ops' && i===samples.length-1 && !dispatch && !project.paymentHold &&
      ['sample_review','sample_approved','bulk_quote','sample_complete'].includes(project.state);
    return '<div class="bill"><strong>Sample v'+s.version+(s.specVersion?' · Specification v'+s.specVersion:'')+
      (s.approved?' · Approved':'')+'</strong><p>'+esc(s.note)+'</p>'+
      (start?'<p>Specification confirmed · '+esc(when(start))+'</p>':'')+
      '<p>Sample recorded complete · '+esc(when(s.submitted))+(elapsedSample?' · '+esc(elapsedSample)+' after confirmation':'')+'</p>'+
      (s.revision?'<p>Requested changes · '+esc(s.revision)+'</p>':'')+
      (dispatch?'<p>DHL waybill · '+esc(dispatch.tracking)+'<br>Dispatched · '+esc(when(dispatch.shipped))+
        (dispatch.received?'<br>Receipt confirmed · '+esc(when(dispatch.received))+' · '+esc(elapsedTransit):'')+
        '</p><a href="https://www.dhl.com/discover/en-hk/ship-with-dhl/track-package" target="_blank" rel="noopener noreferrer">Track on DHL</a>':'')+
      (canDispatch?act('dispatch_sample','登记样衣寄出',input('DHL 运单号','tracking'),{version:s.version}):'')+
      (!staff && dispatch && !dispatch.received?act('receive_sample','Confirm sample delivery','',{version:s.version},true):'')+'</div>';
  }).join('')+'</section>';
}
function financePanel(p) {
  let html = '<h2>收款台账</h2>';
  for (const entry of p.ledger) {
    html += '<div class="bill"><strong>'+esc(entry.kind)+'</strong> · '+fmt(entry.amount,entry.currency)+'<p>'+esc(entry.source)+'</p>';
    if (role==='finance' && entry.kind==='receipt') html += '<details><summary>新增结算、手续费、退款或争议</summary>'+
      act('ledger_adjust','记录调整',select('类型','kind',{settlement:'结算',fee:'手续费',
        ...(entry.source.startsWith('STRIPE-cs_')?{}:{refund:'已确认退款'}),dispute:'争议'})+
        input('金额','amount')+input('交易凭证编号','note'),{transaction:entry.id})+'</details>';
    html += '</div>';
  }
  if (!p.ledger.length) html += '<p>尚无交易。</p>';
  for (const item of p.exceptions) {
    html += '<div class="bill"><strong>'+esc(item.code)+'</strong><p>'+esc(item.note)+'</p>';
    if (item.resolution) html += '<p>'+esc(item.resolution)+'</p>';
    else if (role==='finance') {
      const options = item.code==='Unallocated payment'?{refund:'已退款',allocate:'匹配至当前账单'}:{review:'已核查'};
      html += act('resolve','记录异常处理',select('处理结果','resolution',options)+
        input('退款凭证编号（仅退款时填写）','reference','',{optional:true})+
        input('处理说明和证据','note','',{multiline:true}),{exception:item.id});
    }
    html += '</div>';
  }
  return html;
}
function project(p,staff) {
  const d=p.detail;
  const sample=d.sampleQuotes?.at(-1);
  const bulk=d.bulkQuotes?.at(-1);
  const lastSample=d.samples?.at(-1);
  const qc=d.inspections?.at(-1);
  let [label,next]=states[p.state];
  if (p.state==='sampling' && d.storeOrder) {
    const spec=d.sampleSpecs?.at(-1);
    if (!spec || spec.reopened) [label,next]=['Sample specification needed','Provide the details the studio needs to confirm your sample.'];
    else if (!spec.confirmed) [label,next]=['Specification awaiting review','The studio will review this version before starting the sample.'];
  }
  const actions=actionPanel(p,staff,sample,bulk,lastSample);
  return '<div class="workspace-head"><div><p class="eyebrow">'+esc(p.id)+'</p><h1>'+esc(p.buyer.company)+'</h1><p><strong>'+
    label+'</strong> · '+next+'</p></div><div class="row">'+(staff?
      '<a class="plain-link" href="#staff">工作台</a>'+rolePicker()+'<a class="button secondary" href="#buyer/'+esc(p.token)+'" target="_blank" rel="noopener">打开买家页</a>':
      '<a class="plain-link" href="#track/'+esc(p.id)+'">Track Your Project</a><button class="button secondary" type="button" id="refresh">Refresh status</button>')+'</div></div>'+
    (p.paymentHold?'<div class="panel error" role="status">Payment review is open. Check with finance before proceeding.</div>':'')+
    '<div class="workspace-grid"><div><section class="panel print-target"><h2>Scope & quotes</h2>'+
      '<p>'+esc(p.buyer.service)+' · '+esc(p.buyer.category)+' · '+esc(p.buyer.quantity)+' · '+esc(p.buyer.market)+'</p>'+
      '<p>'+esc(p.buyer.brief)+'</p>'+(p.detail.artwork?'<p>Sample instructions · '+esc(p.detail.artwork)+'</p>':'')+
      (p.buyer.reference?'<p><a target="_blank" rel="noopener noreferrer" href="'+esc(p.buyer.reference)+'">Reference material</a></p>':'')+
      (p.designPdf?'<p><button id="download-design" type="button" class="button secondary" data-filename="'+esc(p.designPdf.filename)+
        '">Download design PDF</button><br>'+esc(p.designPdf.filename)+'</p>':'')+
      (sample?sampleQuote(sample):'')+(bulk?productionQuote(bulk):'')+
      (bulk?.accepted && p.transfer?.beneficiary?'<p>Beneficiary · '+esc(p.transfer.beneficiary)+
        '<br>Transfer reference · '+esc(p.id)+(p.transfer.instructions?'<br>'+esc(p.transfer.instructions):'')+'</p>':'')+
      (sample||bulk?'<button class="button secondary no-print" id="print" type="button">Print / save quote PDF</button>':'')+
      (d.sampleQuotes?.length>1||d.bulkQuotes?.length>1?'<details class="no-print"><summary>Previous quote versions</summary>'+
        (d.sampleQuotes||[]).slice(0,-1).map(sampleQuote).join('')+(d.bulkQuotes||[]).slice(0,-1).map(productionQuote).join('')+'</details>':'')+
      '</section>'+
      sampleSpecHistory(d.sampleSpecs)+
      sampleHistory(p,staff)+
      (qc||d.shipment?'<section class="panel"><h2>QC & shipping</h2>'+
        (qc?'<p>PI v'+qc.version+' · '+(qc.passed?'QC passed':'QC rework required')+' · '+esc(qc.report)+'</p>':'')+
        (d.shipment?'<p>'+esc(d.shipment.carrier)+' · '+esc(d.shipment.tracking)+'</p>':'')+'</section>':'')+
      (actions?'<section class="panel"><h2>'+(staff?'当前操作':'Your next action')+'</h2>'+actions+'</section>':'')+
      '<section class="panel"><h2>Invoices</h2>'+(p.bills.length?p.bills.map(b=>'<div class="bill"><strong>'+stages[b.stage]+'</strong>'+
        '<p>'+fmt(b.amount,b.currency)+' · '+billStatus[b.status]+' · Quote v'+b.version+
        (b.reference?'<br>'+esc(b.reference):'')+'</p>'+pay(b,p,staff)+'</div>').join(''):'<p>Invoices appear after you accept a quote.</p>')+
        '</section>'+(staff?'<section class="panel">'+financePanel(p)+'</section>':'')+'</div><aside>'+
        '<section class="panel"><h2>Project activity</h2><ol class="timeline">'+[...p.events].reverse().map(e=>
          '<li>'+esc(e.label)+'<small>'+esc(when(e.created))+(staff?' · '+esc(e.actor):'')+'</small></li>').join('')+'</ol></section>'+
        (staff?'<section class="panel"><h2>Email outbox</h2>'+p.mail.map(m=>'<details class="quote-card"><summary>'+esc(m.subject)+
          '</summary><p>'+esc(m.recipient)+'</p><p>'+esc(m.body)+'</p></details>').join('')+'</section>':'')+'</aside></div>';
}
function route() {
  const [area,key,extra] = location.hash.slice(1).split('/');
  return {area,key,staff:area==='staff',isWorkspace:['staff','buyer','order','track'].includes(area)&&!extra};
}
let routeVersion=0;
async function render() {
  const seq=++routeVersion;
  const r=route();
  $('#site').hidden=r.isWorkspace;
  workspace.hidden=!r.isWorkspace;
  if (!r.isWorkspace) {
    if (r.area) requestAnimationFrame(()=>document.getElementById(r.area)?.scrollIntoView());
    return;
  }
  workspace.innerHTML='<p role="status">Loading…</p>';
  if (r.area==='track') { workspace.innerHTML=trackForm(r.key || ''); return; }
  if (r.staff && !code) { workspace.innerHTML=login(); return; }
  try {
    const root='/api/'+(r.staff?'admin':'buyer');
    const content=r.area==='order' ? await renderStoreOrder(r.key) :
      r.key ? project(await api(root+'/'+encodeURIComponent(r.key),null,r.staff),r.staff)
      : r.staff ? list(await api(root,null,true)) : '<p>Use the private link from your inquiry.</p>';
    if (seq!==routeVersion) return;
    workspace.innerHTML='<div class="message" id="message" role="status">'+esc(message)+'</div>'+content;
    message='';
  } catch (err) {
    if (seq!==routeVersion) return;
    if (err.status===401 && r.staff) { code='';sessionStorage.removeItem('staff-code');workspace.innerHTML=login(err.message); }
    else workspace.innerHTML='<p class="error" role="alert">'+esc(err.message)+'</p>';
  }
}
function data(form) { return Object.fromEntries(new FormData(form).entries()); }
form.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=form.querySelector('button[type=submit]');
  button.disabled=true;
  $('#inquiry-error').textContent='';
  try {
    const payload=new FormData(form);
    const documentFile=payload.get('designPdf');
    if (!documentFile?.name) payload.delete('designPdf');
    else {
      if (!/\.pdf$/i.test(documentFile.name)) throw new Error('Select a PDF file.');
      if (documentFile.size>10*1024*1024) throw new Error('PDF must be 10 MB or less.');
    }
    const response=await fetch('/api/inquiries',{method:'POST',body:payload});
    const p=await response.json();
    if (!response.ok) throw new Error(p.error || 'Could not submit your inquiry.');
    localStorage.setItem('buyer-token',p.token);
    $('#restore').hidden=false;
    form.reset();
    location.hash='buyer/'+p.token;
    window.scrollTo(0,0);
  } catch(err) { $('#inquiry-error').textContent=err.message; }
  finally { button.disabled=false; }
});
let sdkLoading;
async function hosted(intent) {
  if (intent.pending) { message='Awaiting verified payment notification. Refresh your project shortly.'; await render(); return; }
  if (!sdkLoading) sdkLoading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://static.airwallex.com/components/sdk/v1/index.js';
    script.onload=resolve;
    script.onerror=()=>{sdkLoading=undefined;reject(new Error('Airwallex could not load. Try again.'));};
    document.head.append(script);
  });
  await sdkLoading;
  const {payments}=await window.AirwallexComponentsSDK.init({env:intent.env,enabledElements:['payments']});
  await payments.redirectToCheckout({env:intent.env,mode:'payment',intent_id:intent.intentId,
    client_secret:intent.clientSecret,currency:intent.currency,successUrl:intent.successUrl});
}
workspace.addEventListener('submit',async event=>{
  const f=event.target;
  event.preventDefault();
  if (f.id==='track-form') {
    const button=f.querySelector('button');
    const result=$('#track-result');
    const error=$('#track-error');
    result.replaceChildren();
    error.textContent='';
    button.disabled=true;
    try { result.innerHTML=renderTrackedProject(await api('/api/projects/track',data(f))); }
    catch (err) { error.textContent=err.message; }
    finally { button.disabled=false; }
    return;
  }
  if (f.id==='staff-login') {
    const values=data(f);
    code=values.code.trim(); role=values.role;
    sessionStorage.setItem('staff-code',code); sessionStorage.setItem('staff-role',role);
    await render();
    return;
  }
  if (!f.dataset.action) return;
  const r=route();
  const button=f.querySelector('button');
  button.disabled=true;
  try {
    if (f.dataset.action==='store_ship') {
      const values=data(f);
      await api('/api/admin/store/'+encodeURIComponent(values.order),{tracking:values.tracking},true);
      message='已登记样卡盒发货。'; await render(); return;
    }
    const root='/api/'+(r.staff?'admin':'buyer')+'/'+encodeURIComponent(r.key);
    if (f.dataset.action==='checkout') { await hosted(await api(root+'/checkout',data(f))); return; }
    await api(root,{...data(f),action:f.dataset.action},r.staff);
    message=f.dataset.action==='mock_fail'?'Card declined in simulation. You can try again.':'Project updated.';
    await render();
  } catch(err) { $('#message').textContent=err.message; $('#message').classList.add('error'); }
  finally { button.disabled=false; }
});
workspace.addEventListener('change',event=>{
  if (event.target.id!=='role-picker') return;
  role=event.target.value; sessionStorage.setItem('staff-role',role); render();
});
workspace.addEventListener('click',async event=>{
  const button=event.target.closest('button');
  if (!button) return;
  if (button.id==='download-design') {
    button.disabled=true;
    try {
      const r=route();
      const headers=r.staff?{Authorization:'Bearer '+code,'X-OEM-Role':role}:{};
      const response=await fetch('/api/'+(r.staff?'admin':'buyer')+'/'+encodeURIComponent(r.key)+'/design-pdf',{headers});
      if (!response.ok) throw new Error('Could not download the design PDF.');
      const link=document.createElement('a');
      link.href=URL.createObjectURL(await response.blob());
      link.download=button.dataset.filename;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    } catch (err) {
      const alert=$('#message');
      if (alert) { alert.textContent=err.message; alert.classList.add('error'); }
    } finally { button.disabled=false; }
    return;
  }
  if (button.id==='print') window.print();
  if (button.id==='refresh') await render();
  if (button.id==='signout') { code=''; sessionStorage.removeItem('staff-code'); await render(); }
  if (button.id==='seed') {
    button.disabled=true;
    try {
      await api('/api/admin/demo',{},true);
      message='已添加独立样单与转大货示例。';await render();
    } catch (err) { $('#message').textContent=err.message; }
    finally { button.disabled=false; }
  }
});
document.addEventListener('click',event=>{
  const control=event.target.closest('[data-service],[data-category],#restore');
  if (!control) return;
  if (control.dataset.service) form.elements.service.value=control.dataset.service;
  if (control.dataset.category) form.elements.category.value=control.dataset.category;
  if (control.id==='restore') { location.hash='buyer/'+localStorage.getItem('buyer-token'); window.scrollTo(0,0); }
});
$('#restore').hidden=!localStorage.getItem('buyer-token');
window.addEventListener('hashchange',()=>{ if (route().isWorkspace) window.scrollTo(0,0); render(); });
try { config=await api('/api/config'); syncConfig(); } catch { /* The page still renders when configuration cannot be loaded. */ }
window.__formlinePixels = config.pixels || {};
mountConsent();
initializeStore(config,workspace,render);
render();

