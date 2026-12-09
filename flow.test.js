import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { estimate, products, swatchCount, swatchGroups } from './public/catalog.js';
import { createStripeCheckout, shippingCountries } from './stripe-checkout.js';
import { loadPricebook } from './pricebook.js';

let child, base, directory;
async function start(extraEnv = {}) {
  child = spawn(process.execPath,['server.js'],{
    env:{...process.env,NODE_ENV:'test',OEM_PUBLIC:'',OEM_BIND_HOST:'',OEM_DB:join(directory,'test.sqlite'),PORT:'0',OEM_STAFF_CODE:'test-only',AIRWALLEX_MODE:'mock',
      STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',STRIPE_LIVE:'',OEM_PRICEBOOK_FILE:'',...extraEnv},
    stdio:['ignore','pipe','inherit']
  });
  base = await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Server did not start')),6000);
    child.once('error',reject);
    child.once('exit',code=>reject(Error('Server exited '+code)));
    let output='';
    child.stdout.on('data',chunk=>{
      output+=chunk;
      const match=/Local demo (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) { clearTimeout(timeout);resolve(match[1]); }
    });
  });
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child,'exit');
  child.kill();
  await exit;
}
before(async()=>{directory=await mkdtemp(join(tmpdir(),'oem-test-'));await start();});
after(async()=>{await stop();if(directory)await rm(directory,{recursive:true,force:true});});

async function request(path,body,role,status=200) {
  const headers = {};
  if (role) Object.assign(headers,{authorization:'Bearer test-only','x-oem-role':role});
  if (body) headers['content-type']='application/json';
  const response = await fetch(base+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  const result = await response.json();
  assert.equal(response.status,status,JSON.stringify(result));
  return result;
}
const inquiry = intent => request('/api/inquiries',{
  company:'Buyer <Example>',email:'qa@example.test',category:'Shirt',quantity:'500',service:'OEM',
  market:'France',brief:'260 GSM shirt',intent,reference:'https://example.com/spec'
},null,201);
const staff = (p,role,action,body={},status=200)=>request('/api/admin/'+p.id,{action,...body},role,status);
const buyer = (p,action,body={},status=200)=>request('/api/buyer/'+p.token,{action,...body},null,status);
const sample = {amount:'150',shipping:'0',currency:'USD',revisions:1,deliverables:'Pattern and sample',
  ownership:'Buyer',credit:'no',note:'One fitting round'};
const production = {unit:'10',quantity:'500',shipping:'0',deposit:'1500',style:'T-01',
  breakdown:'Navy 250, chalk 250',delivery:'EXW',note:'QC before balance'};
const stage = (p,name) => p.bills.findLast(b=>b.stage===name);
const bank = (p,bill,amount,reference,currency='USD')=>staff(p,'finance','bank_confirm',{bill:bill.id,amount,currency,note:reference});
async function approveSample(p) {
  const quoted = await staff(p,'sales','quote_sample',sample);
  await buyer(p,'accept_sample',{version:quoted.detail.sampleQuotes.at(-1).version});
  const current = await request('/api/buyer/'+p.token);
  await buyer(p,'mock_pay',{bill:stage(current,'sample').id});
  await staff(p,'ops','submit_sample',{note:'Sample dispatched'});
  await buyer(p,'approve_sample',{version:1});
}

test('independent sample: access isolation, expired quote, retry, revision, close and persistence',async()=>{
  const p=await inquiry('sample');
  const peer=await inquiry('bulk');
  await request('/api/admin/'+p.id,null,null,401);
  await request('/api/buyer/'+p.id,null,null,404);
  const peerView=await request('/api/buyer/'+peer.token);
  assert.equal(peerView.id,peer.id);
  assert.equal(peerView.token,undefined);
  assert.equal(peerView.mail,undefined);
  await staff(p,'finance','quote_sample',sample,403);
  await staff(p,'sales','quote_sample',sample);
  let current=await buyer(p,'accept_sample',{version:1});
  const old=stage(current,'sample');
  await staff(p,'sales','quote_sample',{...sample,amount:'155'});
  await buyer(p,'accept_sample',{version:1},409);
  current=await buyer(p,'accept_sample',{version:2});
  const bill=stage(current,'sample');
  assert.equal(current.bills[0].status,'void');
  await buyer(peer,'mock_pay',{bill:bill.id},404);
  await buyer(p,'mock_pay',{bill:old.id},409);
  current=await buyer(p,'mock_fail',{bill:bill.id});
  assert.equal(current.state,'sample_due');
  await buyer(p,'mock_pay',{bill:bill.id});
  await buyer(p,'mock_pay',{bill:bill.id});
  await staff(p,'ops','submit_sample',{note:'V1 dispatch'});
  await buyer(p,'revise_sample',{version:1,note:'Neck opening too small'});
  await staff(p,'ops','submit_sample',{note:'V2 dispatch'});
  await buyer(p,'approve_sample',{version:1},409);
  await buyer(p,'approve_sample',{version:2});
  await buyer(p,'close_sample');
  await stop(); await start();
  current=await request('/api/admin/'+p.id,null,'owner');
  assert.equal(current.state,'sample_complete');
  assert.equal(current.ledger.filter(l=>l.kind==='receipt').length,1);
  assert.equal(current.detail.samples[0].revision,'Neck opening too small');
  assert.ok(current.detail.samples[1].approved);
  assert.ok(current.mail.some(m=>m.body.includes('/#buyer/'+p.token)));
  assert.equal((await request('/api/admin',null,'owner')).stats.sample.samplePaid,1);
});

test('bulk: bank review, currency exception, revision preserves deposit, QC gates shipment',async()=>{
  const p=await inquiry('bulk');
  await approveSample(p);
  await staff(p,'sales','quote_bulk',production);
  let current=await buyer(p,'accept_bulk',{version:1});
  const deposit=stage(current,'deposit');
  await staff(p,'ops','qc',{outcome:'pass',note:'Premature'},409);
  await buyer(p,'bank_report',{bill:deposit.id,note:'BUYER-DEP'});
  current=await bank(p,deposit,'1400','SHORT');
  assert.equal(current.paymentHold,true);
  current=await bank(p,deposit,'1500','WRONG-CURRENCY','EUR');
  assert.equal(current.exceptions.length,2);
  for (const e of current.exceptions) await staff(p,'finance','resolve',{
    exception:e.id,resolution:'refund',note:'Returned to original payer',reference:'RF-'+e.id
  });
  current=await bank(p,deposit,'1500','BULK-DEPOSIT');
  assert.equal(current.state,'production');
  await bank(p,deposit,'1500','BULK-DEPOSIT');
  current=await staff(p,'ops','qc',{outcome:'fail',note:'Rework seam'});
  assert.equal(current.state,'production');
  await staff(p,'owner','ship',{carrier:'Test',note:'Too early'},409);
  current=await staff(p,'ops','qc',{outcome:'pass',note:'QC01'});
  const old=stage(current,'balance');
  assert.equal(old.amount,350000);
  await staff(p,'sales','quote_bulk',{...production,shipping:'100'});
  current=await buyer(p,'accept_bulk',{version:2});
  assert.equal(current.state,'production');
  assert.equal(current.bills.find(b=>b.id===old.id).status,'void');
  await buyer(p,'bank_report',{bill:old.id,note:'LATE'},409);
  current=await bank(p,old,'3500','LATE-BANK');
  assert.equal(current.paymentHold,true);
  await staff(p,'ops','qc',{outcome:'pass',note:'QC02'},409);
  const late=current.exceptions.at(-1);
  await staff(p,'finance','resolve',{exception:late.id,resolution:'refund',note:'Old quote refund',reference:'RF-LATE'});
  current=await staff(p,'ops','qc',{outcome:'pass',note:'QC02'});
  const balance=stage(current,'balance');
  assert.equal(balance.amount,360000);
  await staff(p,'owner','ship',{carrier:'Test',note:'Too early'},409);
  await buyer(p,'bank_report',{bill:balance.id,note:'BUYER-BAL'});
  current=await bank(p,balance,'3600','BULK-BALANCE');
  assert.equal(current.state,'ready');
  await staff(p,'sales','ship',{carrier:'Test',note:'TRACK'},403);
  await staff(p,'owner','ship',{carrier:'Test',note:'TRACK'});
  current=await buyer(p,'received');
  assert.equal(current.state,'complete');
  assert.equal(current.detail.shipment.tracking,'TRACK');
  const saved=await request('/api/admin/'+p.id,null,'finance');
  assert.equal(saved.ledger.filter(l=>l.kind==='receipt').length,3);
  assert.equal(saved.ledger.filter(l=>l.kind==='refund').length,3);
});

test('sandbox webhook route records one verified payment and leaves a late void payment unallocated',async()=>{
  const p=await inquiry('sample');
  await staff(p,'sales','quote_sample',sample);
  let current=await buyer(p,'accept_sample',{version:1});
  const stale=stage(current,'sample');
  await staff(p,'sales','quote_sample',{...sample,amount:'160'});
  current=await buyer(p,'accept_sample',{version:2});
  const bill=stage(current,'sample');
  await stop();
  const fixture=new DatabaseSync(join(directory,'test.sqlite'));
  const link=fixture.prepare('UPDATE bills SET intent=? WHERE id=?');
  link.run('int_test_void',stale.id);
  link.run('int_test_active',bill.id);
  fixture.close();
  await start({AIRWALLEX_MODE:'sandbox',AIRWALLEX_CLIENT_ID:'test',AIRWALLEX_API_KEY:'test',
    AIRWALLEX_WEBHOOK_SECRET:'test-webhook',AIRWALLEX_ACCOUNT_ID:'acct_test'});
  const hook=async (id,ref,intentId,amount,secret='test-webhook')=>{
    const payload=JSON.stringify({id,name:'payment_intent.succeeded',account_id:'acct_test',
      data:{object:{id:intentId,merchant_order_id:ref,status:'SUCCEEDED',amount,currency:'USD'}}});
    const timestamp=String(Date.now());
    const signature=createHmac('sha256',secret).update(timestamp).update(payload).digest('hex');
    return fetch(base+'/api/airwallex/webhook',{
      method:'POST',headers:{'content-type':'application/json','x-timestamp':timestamp,'x-signature':signature},body:payload
    });
  };
  assert.equal((await hook('evt_bad',bill.id,'int_test_active',160,'invalid')).status,400);
  assert.equal((await hook('evt_active',bill.id,'int_test_active',160)).status,200);
  assert.equal((await hook('evt_active',bill.id,'int_test_active',160)).status,200);
  assert.equal((await hook('evt_again',bill.id,'int_test_active',160)).status,200);
  assert.equal((await hook('evt_void',stale.id,'int_test_void',150)).status,200);
  current=await request('/api/admin/'+p.id,null,'finance');
  assert.equal(current.state,'sampling');
  assert.equal(current.paymentHold,true);
  assert.equal(current.ledger.find(l=>l.kind==='unallocated').bill,stale.id);
  assert.equal(current.ledger.filter(l=>l.kind==='receipt').length,1);
});

const street = {style:'hoodie',gsm:500,wash:'solid',logo:'screen',qty:300};
const stripeCredentials = {STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:'whsec_fixture'};
async function storeRequest(path, body, key, status=200) {
  const headers = body?{'content-type':'application/json'}:{};
  if (key) headers['x-order-key']=key;
  const response=await fetch(base+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result));
  return result;
}

test('streetwear configurations and provider checkout use the catalog and fixed offer amount',async()=>{
  for (const p of products) assert.ok(estimate({...street,style:p.id,gsm:p.standard}).min>0);
  const initial=estimate(street);
  assert.equal(swatchCount,18);
  assert.equal(new Set(swatchGroups.flatMap(g=>g.samples)).size,18);
  assert.deepEqual([initial.min,initial.max],[1950,2300]);
  assert.throws(()=>estimate({...street,style:'tee',gsm:600}));
  const updated=estimate({...street,gsm:600,wash:'acid',logo:'puff',qty:50});
  assert.ok(updated.min>initial.min);
  const order={id:'FORM-0123456789ABCDEF',kind:'sample',amount:29900,created:new Date().toISOString()};
  const mock=async (url,options)=>{
    assert.equal(url,'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(options.headers['Idempotency-Key'],'store-'+order.id);
    assert.equal(options.body.get('line_items[0][price_data][unit_amount]'),'29900');
    assert.equal(options.body.get('payment_method_types[0]'),'card');
    assert.equal(options.body.get('shipping_address_collection[allowed_countries][0]'),'US');
    assert.equal(options.body.get('success_url'),'http://127.0.0.1:4173/#order/'+order.id);
    return Response.json({id:'cs_test_fixture',url:'https://checkout.stripe.com/c/pay/cs_test_fixture'});
  };
  assert.equal((await createStripeCheckout(order,'http://127.0.0.1:4173',{env:stripeCredentials,fetchImpl:mock})).providerId,'cs_test_fixture');
});

test('store mock checkout creates a paid sample project with automatic credit, and separate swatch fulfilment',async()=>{
  await stop(); await start();
  const key=randomUUID();
  const order=await storeRequest('/api/store/checkout',{key,kind:'sample',configuration:street,amount:1},null,201);
  assert.equal(order.mode,'mock');
  const repeated=await storeRequest('/api/store/checkout',{key,kind:'sample',configuration:street},null,201);
  assert.equal(repeated.id,order.id);
  const path='/api/store/orders/'+order.id;
  await storeRequest(path,null,null,404);
  const pending=await storeRequest(path,null,key);
  assert.equal(pending.amount,29900);
  assert.equal(pending.projectToken,undefined);
  const buyerData={name:'Demo Label',email:'studio@example.test',country:'US'};
  const paid=await storeRequest(path+'/simulate',buyerData,key);
  const twice=await storeRequest(path+'/simulate',buyerData,key);
  assert.equal(paid.projectToken,twice.projectToken);
  const buyerPath='/api/buyer/'+paid.projectToken;
  const firstSpec={size:'L',colour:'Charcoal',placement:'Small front chest',
    note:'Puff ink colour: charcoal',reference:'https://example.com/design'};
  const saved=await request(buyerPath,{action:'store_brief',...firstSpec});
  assert.equal(saved.state,'sampling');
  assert.equal(saved.bills[0].amount,29900);
  assert.equal(saved.bills[0].status,'paid');
  assert.equal(saved.detail.configuration.gsm,500);
  assert.equal(saved.detail.sampleSpecs[0].notes,'Puff ink colour: charcoal');
  await staff(saved,'ops','submit_sample',{version:1,note:'Premature'},409);
  await staff(saved,'ops','reopen_store_spec',{version:1,note:'Please confirm a darker colour.'});
  await staff(saved,'ops','confirm_store_spec',{version:1},409);
  await request(buyerPath,{action:'store_brief',...firstSpec,colour:'Faded black',version:1});
  await staff(saved,'ops','confirm_store_spec',{version:1},409);
  await staff(saved,'ops','confirm_store_spec',{version:2});
  await request(buyerPath,{action:'store_brief',...firstSpec,version:2},null,409);
  const specimen=await staff(saved,'ops','submit_sample',{version:2,note:'Paid style, v1'});
  assert.equal(specimen.detail.samples[0].specVersion,2);
  await request(buyerPath,{action:'receive_sample',version:1},null,409);
  await staff(saved,'sales','dispatch_sample',{version:1,tracking:'SAMPLE-TEST'},403);
  await staff(saved,'ops','dispatch_sample',{version:2,tracking:'SAMPLE-TEST'},409);
  const dispatched=await staff(saved,'ops','dispatch_sample',{version:1,tracking:'SAMPLE-TEST'});
  assert.equal(dispatched.detail.samples[0].dispatch.tracking,'SAMPLE-TEST');
  await staff(saved,'ops','dispatch_sample',{version:1,tracking:'DUPLICATE'},409);
  const received=await request(buyerPath,{action:'receive_sample',version:1});
  assert.ok(Date.parse(received.detail.samples[0].dispatch.received)>=Date.parse(dispatched.detail.samples[0].dispatch.shipped));
  assert.equal((await request(buyerPath,{action:'receive_sample',version:1})).events.filter(e=>e.label.includes('confirmed receipt of sample')).length,1);
  await request(buyerPath,{action:'approve_sample',version:1});
  await staff(saved,'sales','quote_bulk',{...production,baseStyle:'tee'},409);
  const underMinimum=await staff(saved,'sales','quote_bulk',{...production,quantity:'49',deposit:'100',baseStyle:'hoodie'});
  assert.equal(underMinimum.detail.bulkQuotes.at(-1).sampleCredit,0);
  const bulkQuote=await staff(saved,'sales','quote_bulk',{...production,credit:'no'});
  assert.equal(bulkQuote.detail.bulkQuotes.at(-1).sampleCredit,29900);
  assert.equal(bulkQuote.detail.bulkQuotes.at(-1).coreStyle.id,'hoodie');
  const swatchKey=randomUUID();
  const swatch=await storeRequest('/api/store/checkout',{key:swatchKey,kind:'swatch'},null,201);
  const swatchPath='/api/store/orders/'+swatch.id;
  await storeRequest(swatchPath+'/simulate',{...buyerData,country:'CN'},swatchKey,400);
  const swatchPaid=await storeRequest(swatchPath+'/simulate',buyerData,swatchKey);
  assert.equal(swatchPaid.amount,5900);
  assert.equal(swatchPaid.projectToken,undefined);
  const dashboard=await request('/api/admin',null,'owner');
  assert.equal(dashboard.orders.find(o=>o.id===swatch.id).status,'paid');
  const dispatch='/api/admin/store/'+swatch.id;
  await request(dispatch,{tracking:'QA-SWATCH'},'sales',403);
  await request(dispatch,{tracking:'QA-SWATCH'},'owner');
  assert.equal((await storeRequest(swatchPath,null,swatchKey)).tracking,'QA-SWATCH');
  const ratedKey=randomUUID();
  const rated=await storeRequest('/api/store/checkout',{key:ratedKey,kind:'swatch',country:'US'},null,201);
  const ratedOrder=await storeRequest('/api/store/orders/'+rated.id,null,ratedKey);
  assert.equal(ratedOrder.amount,5900);
  assert.equal(ratedOrder.shipping,7527);
  assert.equal(ratedOrder.tax,0);
  assert.match((await storeRequest('/api/store/checkout',{key:randomUUID(),kind:'swatch',country:'DE'},null,409)).error,/VAT/);
  assert.match((await storeRequest('/api/store/checkout',{key:randomUUID(),kind:'swatch',country:'FR'},null,409)).error,/shipping/i);
  await storeRequest('/api/store/checkout',{key:randomUUID(),kind:'sample',configuration:street,country:'US'},null,400);
  const sampleKey=randomUUID();
  const sampleShip=await storeRequest('/api/store/checkout',{key:sampleKey,kind:'sample',configuration:street,country:'US',withdrawal:'yes'},null,201);
  assert.equal((await storeRequest('/api/store/orders/'+sampleShip.id,null,sampleKey)).shipping,7527);
});

test('Stripe webhook handles payment, expiry, cumulative refunds and fulfilment holds',async()=>{
  const key=randomUUID();
  const order=await storeRequest('/api/store/checkout',{key,kind:'sample',configuration:street},null,201);
  const boxKey=randomUUID();
  const box=await storeRequest('/api/store/checkout',{key:boxKey,kind:'swatch'},null,201);
  const expiredKey=randomUUID();
  const expired=await storeRequest('/api/store/checkout',{key:expiredKey,kind:'swatch'},null,201);
  await stop();
  const fixture=new DatabaseSync(join(directory,'test.sqlite'));
  const link=fixture.prepare("UPDATE store_orders SET mode='test', provider_id=? WHERE id=?");
  link.run('cs_test_sample',order.id);
  link.run('cs_test_box',box.id);
  link.run('cs_test_expired',expired.id);
  fixture.close();
  await start(stripeCredentials);
  const event={id:'evt_store_test',type:'checkout.session.completed',livemode:false,data:{object:{
    id:'cs_test_sample',payment_intent:'pi_sample_fixture',mode:'payment',client_reference_id:order.id,metadata:{store_order_id:order.id},
    currency:'usd',amount_total:29900,payment_status:'paid',
    customer_details:{name:'Test Brand',email:'stripe@example.test'},
    collected_information:{shipping_details:{name:'Test Brand',address:{country:'US',city:'Example'}}}
  }}};
  const webhook=async (payload,secret=stripeCredentials.STRIPE_WEBHOOK_SECRET)=>{
    const raw=JSON.stringify(payload);
    const stamp=Math.floor(Date.now()/1000);
    const hash=createHmac('sha256',secret).update(stamp+'.').update(raw).digest('hex');
    return fetch(base+'/api/stripe/webhook',{method:'POST',headers:{'stripe-signature':'t='+stamp+',v1='+hash},body:raw});
  };
  assert.equal((await webhook(event,'invalid')).status,400);
  const incorrect=structuredClone(event);
  incorrect.data.object.amount_total=5900;
  assert.equal((await webhook(incorrect)).status,409);
  assert.equal((await storeRequest('/api/store/orders/'+order.id,null,key)).status,'pending');
  assert.equal((await webhook(event)).status,200);
  assert.equal((await webhook(event)).status,200);
  assert.equal((await webhook({...event,id:'evt_replay_other'})).status,200);
  const paid=await storeRequest('/api/store/orders/'+order.id,null,key);
  assert.equal(paid.status,'paid');
  const project=await request('/api/buyer/'+paid.projectToken);
  assert.equal(project.bills.length,1);
  assert.equal(project.bills[0].reference,'STRIPE-cs_test_sample');
  const refund=(id,amount)=>({id,type:'charge.refunded',livemode:false,data:{object:{
    payment_intent:'pi_sample_fixture',amount:29900,currency:'usd',amount_refunded:amount
  }}});
  assert.equal((await webhook(refund('evt_refund_1',8000))).status,200);
  const partiallyRefunded=await storeRequest('/api/store/orders/'+order.id,null,key);
  assert.equal(partiallyRefunded.status,'partially_refunded');
  assert.equal(partiallyRefunded.refunded,8000);
  assert.equal((await webhook(refund('evt_refund_2',29900))).status,200);
  assert.equal((await webhook(refund('evt_refund_late',8000))).status,200);
  assert.equal((await storeRequest('/api/store/orders/'+order.id,null,key)).status,'refunded');
  const staffView=await request('/api/admin/'+project.id,null,'finance');
  assert.equal(staffView.ledger.filter(l=>l.kind==='refund').reduce((sum,l)=>sum+l.amount,0),-29900);
  assert.equal(staffView.paymentHold,true);

  const boxEvent=structuredClone(event);
  boxEvent.id='evt_box_paid';
  Object.assign(boxEvent.data.object,{id:'cs_test_box',payment_intent:'pi_box_fixture',client_reference_id:box.id,
    metadata:{store_order_id:box.id},amount_total:5900});
  const boxRefund={id:'evt_box_refund_first',type:'charge.refunded',livemode:false,data:{object:{
    payment_intent:'pi_box_fixture',metadata:{store_order_id:box.id},amount:5900,currency:'usd',amount_refunded:5900
  }}};
  assert.equal((await webhook(boxRefund)).status,200);
  assert.equal((await webhook(boxEvent)).status,200);
  assert.equal((await storeRequest('/api/store/orders/'+box.id,null,boxKey)).status,'refunded');
  await request('/api/admin/store/'+box.id,{tracking:'FORBIDDEN'},'owner',409);

  const expiredEvent=structuredClone(boxEvent);
  Object.assign(expiredEvent,{id:'evt_expired',type:'checkout.session.expired'});
  Object.assign(expiredEvent.data.object,{id:'cs_test_expired',payment_intent:null,payment_status:'unpaid',
    client_reference_id:expired.id,metadata:{store_order_id:expired.id}});
  assert.equal((await webhook(expiredEvent)).status,200);
  assert.equal((await storeRequest('/api/store/orders/'+expired.id,null,expiredKey)).status,'expired');
});

test('live swatch checkout opens only for enabled DHL countries without changing sample destinations',async()=>{
  const live={STRIPE_SECRET_KEY:'sk_live_fixture',STRIPE_WEBHOOK_SECRET:'whsec_fixture',STRIPE_LIVE:'true',OEM_SWATCH_DHL_COUNTRIES:''};
  assert.deepEqual(shippingCountries('swatch',live),[]);
  assert.ok(shippingCountries('sample',live).includes('US'));
  await stop(); await start(live);
  assert.deepEqual((await request('/api/config')).swatchCountries,[]);
  await storeRequest('/api/store/checkout',{key:randomUUID(),kind:'swatch'},null,409);
  const order={id:'FORM-0123456789ABCDEF',kind:'swatch',amount:5900,created:new Date().toISOString()};
  await assert.rejects(()=>createStripeCheckout(order,'http://127.0.0.1:4173',{env:live,fetchImpl:async()=>{
    assert.fail('No Stripe request should be made when swatch shipping is unavailable.');
  }}),{status:409});
  const approved={...live,OEM_SWATCH_DHL_COUNTRIES:'us, GB XX US'};
  assert.deepEqual(shippingCountries('swatch',approved),['US','GB']);
  await createStripeCheckout(order,'http://127.0.0.1:4173',{env:approved,fetchImpl:async(_url,{body})=>{
    assert.equal(body.get('shipping_address_collection[allowed_countries][0]'),'US');
    assert.equal(body.get('shipping_address_collection[allowed_countries][1]'),'GB');
    assert.equal(body.has('shipping_address_collection[allowed_countries][2]'),false);
    assert.equal(body.has('shipping_options[0][shipping_rate_data][fixed_amount][amount]'),false);
    assert.equal(body.get('line_items[0][price_data][unit_amount]'),'5900');
    assert.equal(String(body.get('line_items[0][price_data][product_data][description]')).includes('included'),false);
    return Response.json({id:'cs_live_fixture',url:'https://checkout.stripe.com/c/pay/cs_live_fixture'});
  }});
  await createStripeCheckout({...order,shipCountry:'US',shippingCents:7527,taxCents:0},'http://127.0.0.1:4173',{env:approved,fetchImpl:async(_url,{body})=>{
    assert.equal(body.get('shipping_address_collection[allowed_countries][0]'),'US');
    assert.equal(body.has('shipping_address_collection[allowed_countries][1]'),false);
    assert.equal(body.get('line_items[1][price_data][unit_amount]'),'7527');
    assert.equal(body.get('line_items[1][price_data][product_data][name]'),'Shipping');
    assert.equal(body.has('shipping_options[0][shipping_rate_data][display_name]'),false);
    return Response.json({id:'cs_live_ship',url:'https://checkout.stripe.com/c/pay/cs_live_ship'});
  }});
});

test('published supplier pricing matches exact configurations, with a stable order snapshot',async()=>{
  const file=join(directory,'pricing.json');
  const version1={version:'test-r1',ranges:{'hoodie/500/solid/screen/300':[2200,2600]},supplierCost:12};
  await writeFile(file,JSON.stringify(version1));
  await stop(); await start({OEM_PRICEBOOK_FILE:file});
  const {pricebook}=await request('/api/config');
  assert.equal(pricebook.supplierCost,undefined);
  assert.equal(estimate(street,pricebook).min,2200);
  assert.equal(estimate({...street,qty:50},pricebook).min,null);
  const key=randomUUID();
  const order=await storeRequest('/api/store/checkout',{key,kind:'sample',configuration:street},null,201);
  assert.equal((await storeRequest('/api/store/orders/'+order.id,null,key)).configuration.pricingVersion,'test-r1');
  await storeRequest('/api/store/checkout',{key:randomUUID(),kind:'sample',configuration:{...street,qty:50}},null,409);
  await writeFile(file,JSON.stringify({version:'test-r2',ranges:{'hoodie/500/solid/screen/300':[2300,2650]}}));
  await stop(); await start({OEM_PRICEBOOK_FILE:file});
  assert.equal((await storeRequest('/api/store/checkout',{key,kind:'sample',configuration:street},null,201)).id,order.id);
  assert.equal((await storeRequest('/api/store/orders/'+order.id,null,key)).configuration.min,2200);
  const updatedKey=randomUUID();
  const updated=await storeRequest('/api/store/checkout',{key:updatedKey,kind:'sample',configuration:street},null,201);
  assert.equal((await storeRequest('/api/store/orders/'+updated.id,null,updatedKey)).configuration.min,2300);
  await writeFile(file,JSON.stringify({version:'invalid',ranges:{'tee/600/solid/screen/50':[2200,2600]}}));
  assert.throws(()=>loadPricebook(file,'mock'),/Invalid pricebook configuration/);
  assert.equal(estimate(street,loadPricebook(undefined,'live')).min,null);
});

test('Hong Kong payee and one-time Airwallex invoice link are exposed to the right buyer only',async()=>{
  await stop(); await start();
  const {company,replyWithin}=await request('/api/config');
  assert.equal(company.name,'');
  assert.equal(company.brn,'');
  assert.equal(company.address,'');
  assert.equal(company.production,'');
  assert.match(replyWithin,/2 business days/);
  for (const path of ['/privacy','/terms','/shipping','/returns','/cancellation','/withdrawal']) {
    assert.equal((await fetch(base+path)).status,200);
  }
  assert.equal((await fetch(base+'/not-a-policy')).status,404);
  const privacy=await (await fetch(base+'/privacy')).text();
  assert.match(privacy,/10 MB/);
  assert.doesNotMatch(privacy,/ORIVELLE|81631159/);
  const home=await (await fetch(base+'/')).text();
  for (const phrase of ['项目后台','YKK','Local simulation','DHL shipping included','ORIVELLE','5–7','81631159']) {
    assert.equal(home.includes(phrase),false,phrase);
  }
  assert.match(home,/illustrations/i);
  const catalogText=await (await fetch(base+'/catalog.js')).text();
  assert.equal(catalogText.includes('YKK'),false);
  assert.equal(catalogText.includes('100% cotton'),false);
  const storeText=await (await fetch(base+'/store.js')).text();
  assert.equal(storeText.includes('Local simulation'),false);
  assert.equal(storeText.includes('DHL shipping included'),false);
  assert.equal(storeText.includes('Simulate payment'),false);
  const buyerUi=await (await fetch(base+'/app.js')).text();
  assert.equal(buyerUi.includes('Demo transfer only'),false);
  assert.equal(buyerUi.includes('Simulate payment'),false);
  assert.equal(buyerUi.includes('Pay with Airwallex sandbox'),false);
  assert.equal(buyerUi.includes('Demo terms only'),false);
  await stop();
  await start({OEM_SELLER_NAME:'Example Seller Limited',OEM_SELLER_BRN:'00000000',OEM_SELLER_EMAIL:'seller@example.test',OEM_PRODUCTION_LOCATION:'Mainland China'});
  const configured=(await request('/api/config')).company;
  assert.equal(configured.name,'Example Seller Limited');
  assert.equal(configured.brn,'00000000');
  assert.equal(configured.email,'seller@example.test');
  assert.equal(configured.production,'Mainland China');
  await stop();
  await start();
  const p=await inquiry('sample');
  const peer=await inquiry('sample');
  await staff(p,'sales','quote_sample',sample);
  const accepted=await buyer(p,'accept_sample',{version:1});
  const bill=stage(accepted,'sample').id;
  const link='https://www.airwallex.com/pay/hk/link/local_test_fixture';
  await buyer(p,'attach_payment_link',{bill,url:link},403);
  await staff(p,'finance','attach_payment_link',{bill,url:'https://www.airwallex.com.example.test/pay/hk/link/test'},400);
  await staff(p,'finance','attach_payment_link',{bill,url:link});
  assert.equal((await request('/api/buyer/'+p.token)).bills[0].hostedPaymentUrl,link);
  assert.equal((await request('/api/buyer/'+peer.token)).bills.length,0);
  await buyer(p,'mock_pay',{bill},409);
  await staff(p,'sales','quote_sample',sample,409);
  await staff(p,'finance','revoke_payment_link',{bill,disabled:'no'},409);
  const paid=await staff(p,'finance','confirm_payment_link',{bill,amount:'150',currency:'USD',note:'local-payment-fixture'});
  assert.equal(paid.state,'sampling');
  assert.equal((await request('/api/buyer/'+p.token)).bills[0].hostedPaymentUrl,undefined);
  assert.equal((await staff(p,'finance','confirm_payment_link',{bill,amount:'150',currency:'USD',note:'local-payment-fixture'})).ledger.length,1);
});

test('private inquiry accepts a PDF, rejects mismatched files, and authorizes downloads per project',async()=>{
  const input={company:'PDF Sample',email:'design@example.test',category:'Custom garment',quantity:'100',
    service:'ODM',market:'United States',brief:'Develop this design from our own brief.'};
  const pdf=Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
  const send=(bytes,name,type)=>{
    const form=new FormData();
    for (const [key,value] of Object.entries(input)) form.append(key,value);
    form.append('designPdf',new Blob([bytes],{type}),name);
    return fetch(base+'/api/inquiries',{method:'POST',body:form});
  };
  assert.equal((await send('<html>invalid</html>','wrong.pdf','application/pdf')).status,400);
  assert.equal((await send(pdf,'wrong.html','text/html')).status,400);
  assert.equal((await send(Buffer.alloc(10*1024*1024+1),'oversize.pdf','application/pdf')).status,413);
  const response=await send(pdf,'样衣方案.pdf','application/pdf');
  assert.equal(response.status,201);
  const project=await response.json();
  assert.deepEqual(project.designPdf,{filename:'样衣方案.pdf',size:pdf.length});
  const other=await inquiry('bulk');
  assert.equal((await fetch(base+'/api/buyer/'+other.token+'/design-pdf')).status,404);
  assert.equal((await fetch(base+'/api/admin/'+project.id+'/design-pdf')).status,401);
  assert.equal((await fetch(base+'/design-pdf')).status,404);
  for (const [path,headers] of [
    ['/api/buyer/'+project.token+'/design-pdf',{}],
    ['/api/admin/'+project.id+'/design-pdf',{authorization:'Bearer test-only','x-oem-role':'sales'}]
  ]) {
    const result=await fetch(base+path,{headers});
    assert.equal(result.status,200);
    assert.equal(result.headers.get('content-type'),'application/pdf');
    assert.match(result.headers.get('content-disposition'),/^attachment;/);
    assert.equal(result.headers.get('cache-control'),'no-store');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),pdf);
  }
});

test('project numbers are sequential per business date, and tracking exposes only verified milestones',async()=>{
  const [p,peer]=await Promise.all([inquiry('sample'),inquiry('bulk')]);
  assert.match(p.id,/^FL-\d{4}-\d{4}-\d{4}$/);
  assert.equal(p.id.slice(0,-4),peer.id.slice(0,-4));
  assert.equal(Math.abs(Number(p.id.slice(-4))-Number(peer.id.slice(-4))),1);
  const track=(number,email,status=200)=>request('/api/projects/track',{number,email},null,status);
  const mismatch=await track(p.id,'wrong@example.test',404);
  const unknown=await track('FL-1999-1103-9999',p.buyer.email,404);
  assert.equal(mismatch.error,unknown.error);
  const received=await track(p.id.toLowerCase(),p.buyer.email.toUpperCase());
  assert.equal(received.status.code,'brief_received');
  assert.equal(received.number,p.id);
  assert.equal(received.timeline[0].state,'current');
  assert.equal(received.timeline[0].at,p.created);
  assert.equal(received.estimated,null);
  for (const secret of ['token','buyer','mail','bills','ledger','detail','designPdf']) assert.equal(received[secret],undefined);
  await staff(p,'sales','quote_sample',sample);
  const accepted=await buyer(p,'accept_sample',{version:1});
  await buyer(p,'mock_pay',{bill:stage(accepted,'sample').id});
  assert.equal((await track(p.id,p.buyer.email)).status.code,'sample_in_progress');
  await staff(p,'ops','submit_sample',{note:'Internal fit notes are not part of tracking.'});
  await staff(p,'ops','dispatch_sample',{version:1,tracking:'1234567890'});
  const dispatched=await track(p.id,p.buyer.email);
  assert.equal(dispatched.status.code,'sample_shipped');
  assert.match(dispatched.timeline.find(step=>step.code==='sample_shipped').tracking.url,/dhl\.com.*1234567890/);
  assert.ok(!JSON.stringify(dispatched).includes('Internal fit notes'));
  await buyer(p,'approve_sample',{version:1});
  await buyer(p,'close_sample');
  const finished=await track(p.id,p.buyer.email);
  assert.equal(finished.status.code,'completed');
  assert.ok(!finished.timeline.some(step=>step.code==='production_in_progress'));
  const staffView=await request('/api/admin/'+p.id,null,'sales');
  assert.ok(staffView.mail.some(mail=>mail.body.includes('/#track') && mail.body.includes(p.id)));
});

test('production refuses loopback, mock checkout, a missing seller email and missing SMTP', async () => {
  const proc = spawn(process.execPath, ['server.js'], {
    env:{...process.env, NODE_ENV:'production', OEM_PUBLIC:'', PORT:'0', OEM_BIND_HOST:'127.0.0.1',
      OEM_DB:join(directory,'prod-refuse.sqlite'), STRIPE_SECRET_KEY:'', STRIPE_WEBHOOK_SECRET:'',
      STRIPE_LIVE:'', OEM_SELLER_EMAIL:'', SMTP_HOST:'', OEM_PUBLIC_ORIGIN:''},
    stdio:['ignore','pipe','pipe']
  });
  let stderr='';
  proc.stderr.on('data', chunk => { stderr += chunk; });
  try {
    const code = await Promise.race([
      once(proc,'exit').then(([status]) => status),
      new Promise((_, reject) => setTimeout(() => reject(new Error('production process hung')), 5000))
    ]);
    assert.equal(code, 1);
    assert.match(stderr, /Refusing to start/);
    assert.match(stderr, /STRIPE_LIVE=true/);
    assert.match(stderr, /OEM_SELLER_EMAIL/);
    assert.match(stderr, /SMTP_HOST/);
    assert.match(stderr, /127\.0\.0\.1/);
    assert.doesNotMatch(stderr, /Local demo only/);
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
});

