import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { destinations, estimate, offers, products, sampleSizes } from './public/catalog.js';
import { createStripeCheckout, shippingCountries, stripeMode, verifyStripeCheckout } from './stripe-checkout.js';
import { loadPricebook } from './pricebook.js';
import { trackingView } from './project-tracking.js';
import { quoteCheckout } from './public/shipping.js';
import { smtpConfig, sendSmtp } from './mail.js';
import { legalDocument, legalPaths } from './legal.js';
import { sendPurchaseReports } from './purchase-report.js';

const pricebook=loadPricebook(process.env.OEM_PRICEBOOK_FILE,stripeMode());

const dbPath = process.env.OEM_DB || 'data/oem.sqlite';
if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, state TEXT NOT NULL,
    buyer TEXT NOT NULL, detail TEXT NOT NULL, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS inquiry_designs (
    project TEXT PRIMARY KEY REFERENCES projects(id), filename TEXT NOT NULL, content BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_number_sequences (
    day TEXT PRIMARY KEY, last_number INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bills (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), stage TEXT NOT NULL,
    amount INTEGER NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, reference TEXT,
    note TEXT NOT NULL, version INTEGER NOT NULL, intent TEXT UNIQUE, credit INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
    label TEXT NOT NULL, actor TEXT NOT NULL, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ledger (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), bill TEXT REFERENCES bills(id),
    kind TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, source TEXT NOT NULL,
    parent TEXT, created TEXT NOT NULL, UNIQUE(kind, source)
  );
  CREATE TABLE IF NOT EXISTS exceptions (
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), bill TEXT REFERENCES bills(id),
    code TEXT NOT NULL, note TEXT NOT NULL, resolution TEXT, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL, sent TEXT
  );
  CREATE TABLE IF NOT EXISTS provider_events (id TEXT PRIMARY KEY, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS invoice_payment_links (
    url TEXT PRIMARY KEY, bill TEXT NOT NULL REFERENCES bills(id), attached TEXT NOT NULL, revoked TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_link_per_bill ON invoice_payment_links(bill) WHERE revoked IS NULL;
  CREATE TABLE IF NOT EXISTS store_orders (
    id TEXT PRIMARY KEY, access_key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL,
    configuration TEXT, mode TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL,
    provider_id TEXT UNIQUE, checkout_url TEXT, project TEXT REFERENCES projects(id), delivery TEXT,
    tracking TEXT, shipping_cents INTEGER NOT NULL DEFAULT 0, tax_cents INTEGER NOT NULL DEFAULT 0,
    ship_country TEXT, marketing_consent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS order_outbox (
    id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, recipient TEXT NOT NULL,
    subject TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL, sent TEXT
  );
  CREATE TABLE IF NOT EXISTS purchase_events (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL,
    currency TEXT NOT NULL, transaction_id TEXT NOT NULL, livemode INTEGER NOT NULL, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS store_stripe_payments (
    order_id TEXT PRIMARY KEY REFERENCES store_orders(id), intent TEXT NOT NULL UNIQUE,
    refunded INTEGER NOT NULL DEFAULT 0, applied_refund INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bills_active ON bills(project, stage)
    WHERE status IN ('due','reported');
`);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const now = () => new Date().toISOString();
function addColumn(table, name, definition) {
  const cols = db.prepare('PRAGMA table_info('+table+')').all();
  if (!cols.some(col => col.name === name)) db.exec('ALTER TABLE '+table+' ADD COLUMN '+definition);
}
addColumn('outbox','sent','sent TEXT');
addColumn('store_orders','shipping_cents','shipping_cents INTEGER NOT NULL DEFAULT 0');
addColumn('store_orders','tax_cents','tax_cents INTEGER NOT NULL DEFAULT 0');
addColumn('store_orders','ship_country','ship_country TEXT');
addColumn('store_orders','marketing_consent','marketing_consent INTEGER NOT NULL DEFAULT 0');
const purchaseQueue = [];
function isProduction() {
  return process.env.NODE_ENV === 'production' || process.env.OEM_PUBLIC === 'true';
}
function orderCharge(order) {
  return order.amount + (order.shipping_cents || 0) + (order.tax_cents || 0);
}
const roles = ['sales','ops','finance','owner'];
const flows = { sample: ['sample_due','sampling'], deposit: ['deposit_due','production'], balance: ['balance_due','ready'] };
const currencies = ['USD','HKD','EUR'];
function need(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
function field(value, name, max = 200) {
  need(typeof value === 'string' && value.trim().length && value.trim().length <= max,
    name + ' is required (max ' + max + ' characters).');
  return value.trim();
}
function money(value, allowZero = false) {
  need(/^\d{1,7}(\.\d{1,2})?$/.test(String(value)), 'Enter an amount with up to two decimal places.');
  const cents = Math.round(Number(value) * 100);
  need(allowZero || cents > 0, 'Amount must be positive.');
  return cents;
}
function currency(value) {
  need(currencies.includes(value),'Select USD, HKD or EUR.');
  return value;
}
function atomic(work) {
  const queued = purchaseQueue.length;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    scheduleMail();
    flushPurchases();
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    purchaseQueue.length = queued;
    throw err;
  }
}
function audit(p, actor, label) {
  run('INSERT INTO audit(project,label,actor,created) VALUES(?,?,?,?)',p.id,label,actor,now());
}
function email(p, subject, body) {
  run('INSERT INTO outbox(project,recipient,subject,body,created) VALUES(?,?,?,?,?)',p.id,
    JSON.parse(p.buyer).email,p.id+' · '+subject,body+'\n\nProject number: '+p.id+
      '\nTrack status with your email: '+localUrl+'/#track\n\nOpen private project: '+localUrl+'/#buyer/'+p.token,now());
}
function queueOrderReceipt(order, delivery, projectId) {
  const shipping = order.shipping_cents || 0;
  const tax = order.tax_cents || 0;
  const dollars = (cents) => 'USD '+(cents/100).toFixed(2);
  let link = '';
  if (projectId) {
    const token = get('SELECT token FROM projects WHERE id=?', projectId)?.token;
    if (token) link = '\n\nOpen your project: '+localUrl+'/#buyer/'+token;
  }
  const body = 'Payment received for '+order.id+'.\nGoods '+dollars(order.amount)+'\nShipping '+dollars(shipping)+
    '\nTax '+dollars(tax)+'\nTotal '+dollars(order.amount+shipping+tax)+link+
    '\n\nTrack status with your email: '+localUrl+'/#track';
  run('INSERT INTO order_outbox(order_id,recipient,subject,body,created) VALUES(?,?,?,?,?)',
    order.id, delivery.email, order.id+' · Payment received', body, now());
}
let mailScheduled = false;
function scheduleMail() {
  if (mailScheduled) return;
  mailScheduled = true;
  setImmediate(() => {
    mailScheduled = false;
    deliverPending().catch(() => console.error('Transactional email was not sent. The outbox still has a copy.'));
  });
}
async function deliverPending() {
  if (!smtpConfig().configured) return;
  const batches = [
    ['outbox', all('SELECT id, recipient, subject, body FROM outbox WHERE sent IS NULL')],
    ['order_outbox', all('SELECT id, recipient, subject, body FROM order_outbox WHERE sent IS NULL')]
  ];
  for (const [table, rows] of batches) {
    for (const row of rows) {
      try {
        await sendSmtp({ to: row.recipient, subject: row.subject, text: row.body });
        run('UPDATE '+table+' SET sent=? WHERE id=?', now(), row.id);
      } catch {
        console.error('Transactional email was not sent. The outbox still has a copy.');
      }
    }
  }
}
function flushPurchases() {
  const batch = purchaseQueue.splice(0);
  for (const purchase of batch) {
    sendPurchaseReports(purchase).catch(() => console.error('Purchase report was not sent.'));
  }
}
function update(p, actor, state, label, notify = true) {
  p.state = state;
  run('UPDATE projects SET state=? WHERE id=?',state,p.id);
  audit(p,actor,label);
  if (notify) email(p,label,'Project status updated. Open your project for details.');
}
function bills(id) { return all('SELECT * FROM bills WHERE project=? ORDER BY rowid',id); }
function openIssues(id) {
  return all('SELECT * FROM exceptions WHERE project=? AND resolution IS NULL ORDER BY rowid',id);
}
function projectView(p, staff = false) {
  const safeBills = bills(p.id).map(({ intent, ...bill }) => {
    const link=get('SELECT url FROM invoice_payment_links WHERE bill=? AND revoked IS NULL',bill.id);
    return { ...bill,...((staff || bill.status==='due') && link ? {hostedPaymentUrl:link.url}:{}),
      ...(staff?{intent}:{}) };
  });
  const { token, ...safe } = p;
  const design=get('SELECT filename, length(content) AS size FROM inquiry_designs WHERE project=?',p.id);
  return { ...safe, buyer: JSON.parse(p.buyer), detail: JSON.parse(p.detail), bills: safeBills,
    ...(design ? {designPdf:design} : {}),
    events: all('SELECT label,created,actor FROM audit WHERE project=? ORDER BY id',p.id),
    ...(staff && safeBills.some(b => b.stage !== 'sample') ? { transfer } : {}),
    paymentHold: Boolean(openIssues(p.id).length), ...(staff ? {
      token, ledger: all('SELECT * FROM ledger WHERE project=? ORDER BY rowid',p.id),
      exceptions: all('SELECT * FROM exceptions WHERE project=? ORDER BY rowid',p.id),
      mail: all('SELECT * FROM outbox WHERE project=? ORDER BY id DESC',p.id)
    } : {}) };
}
function active(id, stage) {
  return get("SELECT * FROM bills WHERE project=? AND stage=? AND status IN ('due','reported')",id,stage);
}
function issue(p, stage, cents, curr, version, note) {
  run('INSERT INTO bills(id,project,stage,amount,currency,status,note,version) VALUES(?,?,?,?,?,?,?,?)',
    randomUUID(),p.id,stage,cents,curr,'due',note,version);
}
function record(p, bill, kind, cents, curr, source, parent = null) {
  const id = randomUUID();
  run('INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?,?)',id,p.id,bill?.id || null,kind,cents,curr,source,parent,now());
  return id;
}
function issueException(p, bill, code, note, actor) {
  run('INSERT INTO exceptions VALUES(?,?,?,?,?,?,?)',randomUUID(),p.id,bill?.id || null,code,note,null,now());
  audit(p,actor,'Payment exception · '+code);
}
function net(p, group) {
  const row = get(`SELECT COALESCE(SUM(l.amount),0) total FROM ledger l JOIN bills b ON l.bill=b.id
    WHERE l.project=? AND b.stage ${group === 'sample' ? '=' : '<>'} 'sample'
    AND l.kind IN ('receipt','allocation_reversal')`,p.id);
  return row.total;
}
function quoteTotal(quote) {
  return quote.total - quote.sampleCredit;
}
function payable(p, bill, actor, source, cents, curr) {
  const existing = get("SELECT * FROM ledger WHERE kind IN ('receipt','unallocated') AND source=?",source);
  if (existing) {
    if (existing.bill !== bill.id || existing.amount !== cents || existing.currency !== curr) {
      issueException(p,bill,'Duplicate reference',source,actor);
    }
    return;
  }
  if (!['due','reported'].includes(bill.status) || p.state !== flows[bill.stage][0] ||
      cents !== bill.amount || curr !== bill.currency || openIssues(p.id).length) {
    const id = record(p,bill,'unallocated',cents,curr,source);
    issueException(p,bill,'Unallocated payment',id+' · '+curr+' '+(cents/100).toFixed(2),actor);
    return;
  }
  record(p,bill,'receipt',cents,curr,source);
  run("UPDATE bills SET status='paid', reference=? WHERE id=?",source,bill.id);
  update(p,actor,flows[bill.stage][1],{
    sample:'Sample fee received', deposit:'Production deposit received · cleared to start',
    balance:'Final balance received · ready to release'
  }[bill.stage]);
}
function requireClear(p) {
  need(!openIssues(p.id).length,'Resolve the outstanding payment exceptions first.',409);
}
const projectDate=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'});
function nextProjectNumber(created) {
  const parts=Object.fromEntries(projectDate.formatToParts(new Date(created)).map(part=>[part.type,part.value]));
  const day=parts.year+'-'+parts.month+parts.day;
  const row=get('INSERT INTO project_number_sequences VALUES(?,1) ON CONFLICT(day) DO UPDATE SET last_number=last_number+1 RETURNING last_number',day);
  need(row.last_number<=9999,'Daily project number capacity reached.',503);
  return 'FL-'+day+'-'+String(row.last_number).padStart(4,'0');
}
function inquiry(b) {
  const buyer = {
    company:field(b.company,'Company'),email:field(b.email,'Email'),service:field(b.service,'Service'),
    category:field(b.category,'Garment category'),quantity:field(b.quantity,'Quantity'),
    market:field(b.market,'Destination'),brief:field(b.brief,'Project brief',2500),
    intent: b.intent === 'sample' ? 'sample' : 'bulk'
  };
  need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email),'Enter a valid email.');
  if (b.reference) {
    const reference = field(b.reference,'Reference URL',1000);
    const parsed = URL.parse(reference);
    need(parsed && ['http:','https:'].includes(parsed.protocol),'Use an HTTPS or HTTP reference link.');
    buyer.reference = reference;
  }
  const created=now();
  const id=nextProjectNumber(created);
  run('INSERT INTO projects VALUES(?,?,?,?,?,?)',id,randomBytes(24).toString('base64url'),
    'inquiry',JSON.stringify(buyer),'{}',created);
  const p = get('SELECT * FROM projects WHERE id=?',id);
  audit(p,'buyer','Inquiry received');
  email(p,'Inquiry received','Thank you for sending your brief. Use the private link below to open your project.');
  return p;
}

function action(p, body, actor) {
  const { id } = p;
  const detail = JSON.parse(p.detail);
  const sampleQuotes = detail.sampleQuotes ||= [];
  const bulkQuotes = detail.bulkQuotes ||= [];
  const samples = detail.samples ||= [];
  const role = (...allowed) => need(allowed.includes(actor),'This role cannot perform that action.',403);
  const at = (...allowed) => need(allowed.includes(p.state),'This action is unavailable at the current stage.',409);
  const version = (actual) => need(Number(body.version) === actual,'This version changed. Refresh and review it again.',409);
  const move = (next,label,notify) => update(p,actor,next,label,notify);
  const supportedRefund = (entry,cents) => {
    const used = get("SELECT COALESCE(SUM(-amount),0) total FROM ledger WHERE parent=? AND kind='refund'",entry.id).total;
    need(cents <= entry.amount-used,'Refund exceeds the remaining transaction amount.',409);
  };
  switch (body.action) {
    case 'quote_sample': {
      role('sales'); at('inquiry','sample_quote','sample_due');
      requireClear(p);
      need(!get("SELECT l.url FROM invoice_payment_links l JOIN bills b ON b.id=l.bill WHERE b.project=? AND b.stage='sample' AND b.status='due' AND l.revoked IS NULL",id),
        'Deactivate the existing Airwallex link before reissuing the quote.',409);
      need(active(id,'sample')?.status !== 'reported','Resolve the transfer report before replacing this quote.',409);
      const revisions = Number(body.revisions);
      need(Number.isInteger(revisions) && revisions >= 0 && revisions <= 20,'Enter zero to twenty revisions.');
      const service = money(body.amount);
      const shipping = money(body.shipping ?? 0,true);
      const quote = { version:sampleQuotes.length+1, service, shipping, cents:service+shipping,
        currency:currency(body.currency), deliverables:field(body.deliverables,'Deliverables'), revisions,
        ownership:field(body.ownership,'Pattern ownership'), credit:body.credit === 'yes',
        terms:field(body.note,'Sample terms',2000), issued:now() };
      run("UPDATE bills SET status='void' WHERE project=? AND stage='sample' AND status='due'",id);
      sampleQuotes.push(quote);
      move('sample_quote','Sample quote v'+quote.version+' issued');
      break;
    }
    case 'accept_sample': {
      role('buyer'); at('sample_quote'); requireClear(p);
      const quote = sampleQuotes.at(-1);
      version(quote.version);
      quote.accepted = now();
      issue(p,'sample',quote.cents,quote.currency,quote.version,'Pattern and sample work');
      move('sample_due','Buyer accepted sample quote v'+quote.version);
      break;
    }
    case 'submit_sample': {
      role('ops'); at('sampling'); requireClear(p);
      need(net(p,'sample') >= sampleQuotes.at(-1).cents,'Sample payment is outstanding.',409);
      const spec=detail.sampleSpecs?.at(-1);
      if (detail.storeOrder) {
        need(spec?.confirmed && !spec.reopened,'Confirm the current sample specification before submitting a sample.',409);
        version(spec.version);
      }
      const sample = { version:samples.length+1, note:field(body.note,'Sample details or tracking',1000), submitted:now(),
        ...(spec ? {specVersion:spec.version} : {}) };
      samples.push(sample);
      move('sample_review','Sample v'+sample.version+' ready for review');
      break;
    }
    case 'dispatch_sample': {
      role('ops'); at('sample_review','sample_approved','bulk_quote','sample_complete'); requireClear(p);
      const sample=samples.at(-1);
      version(sample.version);
      need(!sample.dispatch,'This sample version already has a dispatch record.',409);
      sample.dispatch={ tracking:field(body.tracking,'DHL waybill',80), shipped:now() };
      audit(p,actor,'Sample v'+sample.version+' dispatched via DHL');
      email(p,'Sample v'+sample.version+' dispatched','DHL waybill: '+sample.dispatch.tracking);
      break;
    }
    case 'receive_sample': {
      role('buyer');
      const sample=samples.find(s=>s.version===Number(body.version));
      need(sample?.dispatch,'No dispatch record exists for that sample version.',409);
      if (sample.dispatch.received) break;
      sample.dispatch.received=now();
      audit(p,actor,'Buyer confirmed receipt of sample v'+sample.version);
      break;
    }
    case 'store_brief': {
      role('buyer'); at('sampling');
      need(detail.storeOrder,'This action is for a sample pack.',409);
      requireClear(p);
      const specs=detail.sampleSpecs ||= [];
      const latest=specs.at(-1);
      if (latest) {
        version(latest.version);
        need(!latest.confirmed || latest.reopened,'The specification is locked. Ask the studio to reopen it.',409);
      }
      need(sampleSizes.includes(body.size),'Choose a supported sample size.');
      const buyer = JSON.parse(p.buyer);
      const spec={ version:specs.length+1,size:body.size,colour:field(body.colour,'Sample colour'),
        placement:field(body.placement,'Logo placement'),notes:field(body.note,'Artwork, fit or production notes',2000),submitted:now() };
      if (body.reference) {
        const reference = URL.parse(field(body.reference,'Artwork URL',1000));
        need(reference && ['http:','https:'].includes(reference.protocol),'Use an HTTPS or HTTP artwork link.');
        spec.reference=reference.href;
      }
      if (spec.reference) buyer.reference=spec.reference;
      else delete buyer.reference;
      specs.push(spec);
      p.buyer=JSON.stringify(buyer);
      run('UPDATE projects SET buyer=? WHERE id=?',p.buyer,id);
      audit(p,actor,'Buyer submitted sample specification v'+spec.version);
      break;
    }
    case 'confirm_store_spec': {
      role('ops'); at('sampling'); requireClear(p);
      const spec=detail.sampleSpecs?.at(-1);
      need(detail.storeOrder && spec && !spec.confirmed && !spec.reopened,'No current specification is ready for confirmation.',409);
      need(net(p,'sample')>=sampleQuotes.at(-1).cents,'Sample payment is outstanding.',409);
      version(spec.version);
      spec.confirmed=now();
      audit(p,actor,'Studio confirmed sample specification v'+spec.version);
      email(p,'Sample specification v'+spec.version+' confirmed','The studio has confirmed your specification. Check the project for your sample.');
      break;
    }
    case 'reopen_store_spec': {
      role('ops'); at('sampling');
      const spec=detail.sampleSpecs?.at(-1);
      need(detail.storeOrder && spec && !spec.reopened,'No current specification is available to reopen.',409);
      version(spec.version);
      spec.reopened=now();
      spec.reason=field(body.note,'Clarification needed',1000);
      audit(p,actor,'Studio requested updates to sample specification v'+spec.version);
      email(p,'Sample specification clarification needed',spec.reason);
      break;
    }
    case 'revise_sample': {
      role('buyer'); at('sample_review');
      const sample = samples.at(-1);
      version(sample.version);
      sample.revision = field(body.note,'Revision notes',1000);
      move('sampling','Buyer requested changes to sample v'+sample.version);
      break;
    }
    case 'approve_sample': {
      role('buyer'); at('sample_review'); requireClear(p);
      const sample = samples.at(-1);
      version(sample.version);
      sample.approved = now();
      move('sample_approved','Buyer approved sample v'+sample.version);
      break;
    }
    case 'close_sample':
      role('buyer'); at('sample_approved'); requireClear(p);
      move('sample_complete','Sample-only project closed');
      break;
    case 'reopen_sample':
      role('buyer'); at('sample_complete'); requireClear(p);
      move('sample_approved','Buyer requested a bulk quote');
      break;
    case 'quote_bulk': {
      role('sales'); at('sample_approved','bulk_quote','deposit_due','production','balance_due','ready');
      requireClear(p);
      need(!get("SELECT l.url FROM invoice_payment_links l JOIN bills b ON b.id=l.bill WHERE b.project=? AND b.stage<>'sample' AND b.status='due' AND l.revoked IS NULL",id),
        'Deactivate the existing Airwallex link before reissuing the quote.',409);
      need(!bills(id).some(b => b.status === 'reported'),'Resolve the transfer report before replacing this quote.',409);
      const quantity = Number(body.quantity);
      need(Number.isInteger(quantity) && quantity > 0 && quantity <= 100000,'Enter an integer quantity above zero.');
      const unit = money(body.unit);
      const shipping = money(body.shipping ?? 0,true);
      const total = unit*quantity+shipping;
      const deposit = money(body.deposit,true);
      const sample = sampleQuotes.at(-1);
      const curr = bulkQuotes.at(-1)?.currency || sample.currency;
      const base=detail.storeOrder ? products.find(product=>product.id===detail.configuration?.style) : null;
      if (detail.storeOrder) {
        need(base,'The sampled core silhouette is missing.',409);
        need(body.baseStyle===undefined || body.baseStyle===base.id,'Create a separate sample project for a different core silhouette.',409);
      }
      const useCredit = detail.storeOrder ? quantity >= 50 : body.credit === 'yes' && sample.credit;
      const sampleCredit = useCredit ? Math.min(sample.service,net(p,'sample')) : 0;
      const paid = net(p,'bulk');
      need(paid <= total-sampleCredit,'The revised total is below the amount already allocated. Record a refund before re-quoting.',409);
      need(deposit <= total-sampleCredit,'The deposit cannot exceed the net production total.');
      const quote = { version:bulkQuotes.length+1, sampleVersion:samples.at(-1).version,
        ...(base?{coreStyle:{id:base.id,name:base.name}}:{}),
        quantity, unit, shipping, total, deposit, sampleCredit, currency:curr,
        style:field(body.style,'Style reference'), breakdown:field(body.breakdown,'Size and colour breakdown',2000),
        delivery:field(body.delivery,'Delivery terms'), terms:field(body.note,'Production terms',2000), issued:now() };
      run("UPDATE bills SET status='void' WHERE project=? AND stage IN ('deposit','balance') AND status='due'",id);
      bulkQuotes.push(quote);
      move('bulk_quote','Production quote v'+quote.version+' issued');
      break;
    }
    case 'accept_bulk': {
      role('buyer'); at('bulk_quote'); requireClear(p);
      const quote = bulkQuotes.at(-1);
      version(quote.version);
      quote.accepted = now();
      const due = quote.deposit-net(p,'bulk');
      if (due > 0) {
        issue(p,'deposit',due,quote.currency,quote.version,'Production deposit · remaining amount');
        move('deposit_due','Buyer accepted production quote v'+quote.version);
      } else move('production','Buyer accepted production quote v'+quote.version+' · deposit covered');
      break;
    }
    case 'qc': {
      role('ops'); at('production'); requireClear(p);
      const quote = bulkQuotes.at(-1);
      need(net(p,'bulk') >= quote.deposit,'The production deposit must be covered.',409);
      const pass = body.outcome === 'pass';
      need(pass || body.outcome === 'fail','Select the QC outcome.');
      detail.inspections ||= [];
      detail.inspections.push({ version:quote.version, passed:pass, report:field(body.note,'QC report or inspection reference',1500), inspected:now() });
      if (!pass) { move('production','QC did not pass · production rework required'); break; }
      const balance = quoteTotal(quote)-net(p,'bulk');
      if (balance > 0) {
        issue(p,'balance',balance,quote.currency,quote.version,'Final balance after QC');
        move('balance_due','QC passed · balance invoice issued');
      } else move('ready','QC passed · balance already covered');
      break;
    }
    case 'ship': {
      role('owner'); at('ready'); requireClear(p);
      const quote = bulkQuotes.at(-1);
      const qc = detail.inspections?.at(-1);
      need(qc?.passed && qc.version === quote.version && net(p,'bulk') >= quoteTotal(quote),'Current QC and full payment are required.',409);
      need(!quote.sampleCredit || net(p,'sample') >= quote.sampleCredit,'The sample credit changed. Reissue and confirm the production quote before shipment.',409);
      detail.shipment = { carrier:field(body.carrier,'Carrier'), tracking:field(body.note,'Tracking reference'), released:now() };
      move('shipped','Shipment released');
      break;
    }
    case 'received':
      role('buyer'); at('shipped');
      move('complete','Buyer confirmed delivery');
      break;
    case 'attach_payment_link':
    case 'revoke_payment_link':
    case 'confirm_payment_link': {
      role('finance');
      const bill=get('SELECT * FROM bills WHERE id=? AND project=?',String(body.bill || ''),id);
      need(bill,'Invoice not found.',404);
      const link=get('SELECT * FROM invoice_payment_links WHERE bill=? AND revoked IS NULL',bill.id);
      if (body.action==='attach_payment_link') {
        requireClear(p);
        need(bill.status==='due' && p.state===flows[bill.stage][0],'Select the current unpaid invoice.',409);
        need(!bill.intent && !link,'A payment route is already attached to this invoice.',409);
        const url=URL.parse(field(body.url,'Airwallex payment link',1000));
        need(url && url.origin==='https://www.airwallex.com' && !url.username && !url.password &&
          /^\/pay\/[a-z]{2}\/link\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) && !url.hash && !url.search,
          'Use the original Airwallex hosted Payment Link.');
        need(!get('SELECT bill FROM invoice_payment_links WHERE url=?',url.href),'This link already belongs to another invoice.',409);
        run('INSERT INTO invoice_payment_links(url,bill,attached) VALUES(?,?,?)',url.href,bill.id,now());
        audit(p,actor,'Airwallex payment link added for '+bill.stage+' invoice');
      } else if (body.action==='revoke_payment_link') {
        need(link && body.disabled==='yes','First deactivate the link in Airwallex.',409);
        run('UPDATE invoice_payment_links SET revoked=? WHERE url=?',now(),link.url);
        audit(p,actor,'Finance recorded that the Airwallex link was deactivated');
      } else {
        need(link || get('SELECT url FROM invoice_payment_links WHERE bill=?',bill.id),'No hosted payment link is attached to this invoice.',409);
        const source='AIRWALLEX-LINK-'+field(body.note,'Airwallex transaction reference');
        payable(p,bill,actor,source,money(body.amount),currency(body.currency));
      }
      break;
    }
    case 'bank_report':
    case 'bank_reset':
    case 'bank_confirm':
    case 'mock_fail':
    case 'mock_pay': {
      const bill = get('SELECT * FROM bills WHERE id=? AND project=?',String(body.bill || ''),id);
      need(bill,'Invoice not found.',404);
      if (body.action.startsWith('mock_')) {
        role('buyer');
        need(paymentMode === 'mock' && bill.stage === 'sample','Simulated cards are available for sample fees in mock mode.',403);
        if (bill.status === 'paid' && body.action === 'mock_pay') break;
        need(!get('SELECT bill FROM invoice_payment_links WHERE bill=? AND revoked IS NULL',bill.id),'Use the hosted payment link for this invoice.',409);
        need(bill.status === 'due' && p.state === flows.sample[0],'Invoice is no longer payable.',409);
        requireClear(p);
        if (body.action === 'mock_fail') {
          audit(p,actor,'Simulated card declined · invoice remains due');
        } else payable(p,bill,actor,'MOCK-'+bill.id,bill.amount,bill.currency);
      } else if (body.action === 'bank_report') {
        role('buyer');
        need(bill.stage !== 'sample' && bill.status === 'due' && p.state === flows[bill.stage][0],'Invoice is no longer payable by bank transfer.',409);
        need(!get('SELECT bill FROM invoice_payment_links WHERE bill=? AND revoked IS NULL',bill.id),'Use the hosted payment link for this invoice.',409);
        requireClear(p);
        run("UPDATE bills SET status='reported', reference=? WHERE id=?",field(body.note,'Transfer reference'),bill.id);
        audit(p,actor,'Buyer reported a bank transfer · awaiting verification');
      } else {
        role('finance');
        need(bill.stage !== 'sample','This bill uses Airwallex cards.',409);
        if (body.action === 'bank_reset') {
          need(bill.status === 'reported','No transfer report to reset.',409);
          run("UPDATE bills SET status='due', reference=NULL WHERE id=?",bill.id);
          audit(p,actor,'Transfer report returned · '+field(body.note,'Reason',1000));
          break;
        }
        const source = 'BANK-'+field(body.note,'Bank ledger reference');
        if (bill.status === 'paid' && bill.reference === source) break;
        need(bill.status === 'reported' || bill.status === 'void' || bill.status === 'paid',
          'Await the buyer transfer report.',409);
        payable(p,bill,actor,source,money(body.amount),currency(body.currency));
      }
      break;
    }
    case 'resolve': {
      role('finance');
      const entry = get('SELECT * FROM exceptions WHERE id=? AND project=? AND resolution IS NULL',String(body.exception || ''),id);
      need(entry,'Open exception not found.',404);
      const note = field(body.note,'Resolution and evidence',1500);
      const unallocated = entry.code === 'Unallocated payment'
        ? get("SELECT * FROM ledger WHERE id=? AND project=? AND kind='unallocated'",entry.note.split(' · ')[0],id) : null;
      if (unallocated) {
        const bill = get('SELECT * FROM bills WHERE id=?',unallocated.bill);
        if (body.resolution === 'refund') {
          supportedRefund(unallocated,unallocated.amount);
          record(p,bill,'refund',-unallocated.amount,unallocated.currency,field(body.reference,'Refund reference'),unallocated.id);
        } else {
          need(body.resolution === 'allocate','Select refund or allocate to a matching current bill.');
          const target = active(id,bill.stage);
          need(target && target.amount === unallocated.amount && target.currency === unallocated.currency &&
            p.state === flows[target.stage][0] && openIssues(id).length === 1,
            'Allocation requires a matching current bill and no other open exception.',409);
          record(p,target,'receipt',unallocated.amount,unallocated.currency,'ALLOC-'+unallocated.id,unallocated.id);
          run("UPDATE bills SET status='paid', reference=? WHERE id=?",unallocated.source,target.id);
          move(flows[target.stage][1],'Verified payment allocated to current bill');
        }
      } else need(body.resolution === 'review','Record the outcome of the review.');
      run('UPDATE exceptions SET resolution=? WHERE id=?',body.resolution+' · '+note,entry.id);
      audit(p,actor,'Payment exception resolved');
      break;
    }
    case 'ledger_adjust': {
      role('finance');
      const entry = get('SELECT * FROM ledger WHERE project=? AND id=?',id,String(body.transaction || ''));
      need(entry?.kind === 'receipt','Select an original payment transaction.',404);
      const bill = get('SELECT * FROM bills WHERE id=?',entry.bill);
      const cents = money(body.amount);
      const reference = field(body.note,'Provider or bank reference');
      const kind = body.kind;
      need(['settlement','fee','refund','dispute'].includes(kind),'Select an adjustment type.');
      if (kind === 'refund') {
        need(!entry.source.startsWith('STRIPE-cs_'),'Record Stripe refunds in Stripe. They sync to this ledger via webhook.',409);
        supportedRefund(entry,cents);
      }
      need(cents <= entry.amount,'Adjustment exceeds the payment amount.',409);
      need(!get('SELECT id FROM ledger WHERE kind=? AND source=?',kind,reference),'Adjustment reference already exists.',409);
      record(p,bill,kind,kind === 'settlement' ? cents : -cents,entry.currency,reference,entry.id);
      if (kind === 'refund') {
        record(p,bill,'allocation_reversal',-cents,entry.currency,'REV-'+reference,entry.id);
        issueException(p,bill,'Refund recorded','Review affected fulfilment balance · '+reference,actor);
      }
      if (kind === 'dispute') issueException(p,bill,'Payment disputed',reference,actor);
      audit(p,actor,'Finance recorded '+kind+' · '+reference);
      break;
    }
    default: need(false,'Unknown action.');
  }
  p.detail = JSON.stringify(detail);
  run('UPDATE projects SET detail=? WHERE id=?',p.detail,id);
  return projectView(p,actor !== 'buyer');
}

function stats(projects) {
  const groups = { sample:[],bulk:[] };
  for (const p of projects) groups[p.buyer.intent === 'sample' ? 'sample' : 'bulk'].push(p);
  return Object.fromEntries(Object.entries(groups).map(([key,list]) => {
    const quoted = list.filter(p => p.detail.sampleQuotes?.length);
    const approved = list.filter(p => p.detail.samples?.some(s => s.approved));
    return [key,{ projects:list.length, quoted:quoted.length,
      averageMinutes:quoted.length ? Math.round(quoted.reduce((acc,p) =>
        acc+(Date.parse(p.detail.sampleQuotes[0].issued)-Date.parse(p.created)),0)/quoted.length/60000) : null,
      samplePaid:quoted.filter(p => p.bills.some(b => b.stage === 'sample' && b.status === 'paid')).length,
      approved:approved.length, bulkConverted:approved.filter(p =>
        p.bills.some(b => b.stage === 'deposit' && b.status === 'paid') ||
        ['production','balance_due','ready','shipped','complete'].includes(p.state)).length }];
  }));
}

function demo() {
  const shared = { service:'OEM',category:'Heavyweight jersey tee',quantity:'300–999 pcs',market:'United States',
    brief:'Demo only. Develop a 260 GSM tee, navy and chalk, S–XL, with a printed neck label.' };
  const seeded = inquiry({...shared,company:'Demo · North Studio',email:'north@example.test',intent:'bulk'});
  inquiry({...shared,company:'Demo · Alder Design',email:'alder@example.test',quantity:'Sample only',intent:'sample',service:'ODM'});
  return seeded;
}

function storeConfig(value) {
  try { return estimate(value,pricebook); }
  catch (err) { need(false,err.message); }
}
function orderView(order, staff = false) {
  const project = order.project ? get('SELECT id, token FROM projects WHERE id=?',order.project) : null;
  const refunded = get('SELECT refunded FROM store_stripe_payments WHERE order_id=?',order.id)?.refunded || 0;
  const status = refunded>=orderCharge(order) ? 'refunded' : refunded>0 ? 'partially_refunded' : order.status;
  return { id:order.id,kind:order.kind,amount:order.amount,status,refunded,mode:order.mode,
    shipping:order.shipping_cents||0, tax:order.tax_cents||0, country:order.ship_country||null,
    created:order.created, configuration:JSON.parse(order.configuration),tracking:order.tracking,
    ...(project ? { projectToken:project.token,projectNumber:project.id } : {}),
    ...(staff ? { delivery:JSON.parse(order.delivery), project:order.project } : {}) };
}
function storeFromRequest(req,id) {
  const order = get('SELECT * FROM store_orders WHERE id=? AND access_key=?',id,String(req.headers['x-order-key'] || ''));
  need(order,'Order not found. Open this receipt from the browser used to place the order.',404);
  return order;
}
function createOrder(body, mode) {
  const key = body.key;
  need(typeof key==='string' && /^[a-zA-Z0-9_-]{24,100}$/.test(key),'Invalid checkout request key.');
  need(typeof body.kind==='string' && Object.hasOwn(offers,body.kind),'Choose an available offer.');
  const configuration = body.kind==='sample' ? storeConfig(body.configuration) : null;
  const existing = get('SELECT * FROM store_orders WHERE access_key=?',key);
  if (existing) {
    const saved=JSON.parse(existing.configuration);
    need(existing.kind===body.kind && (!configuration ||
      ['style','gsm','qty','wash','logo'].every(key=>saved?.[key]===configuration[key])),
      'This checkout key already belongs to a different order.',409);
    return existing;
  }
  need(!configuration || configuration.min!==null,'This configuration needs an individual quote.',409);
  need(shippingCountries(body.kind).length,'Swatch shipping is not available for online checkout yet.',409);
  const priced = priceCheckout(body, mode);
  const id = 'FORM-'+randomBytes(8).toString('hex').toUpperCase();
  run('INSERT INTO store_orders(id,access_key,kind,amount,configuration,mode,status,created,shipping_cents,tax_cents,ship_country,marketing_consent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    id,key,body.kind,offers[body.kind].cents,JSON.stringify(configuration),mode,'pending',now(),
    priced.shippingCents,priced.taxCents,priced.shipCountry,priced.consent);
  return get('SELECT * FROM store_orders WHERE id=?',id);
}
function priceCheckout(body, mode) {
  const code = String(body.country || '').toUpperCase();
  if (!code && mode === 'mock') return { shippingCents:0, taxCents:0, shipCountry:null, consent:0 };
  need(code, 'Choose a shipping destination before checkout.');
  if (body.kind === 'swatch') need(shippingCountries('swatch').includes(code), 'That destination is not open for swatch checkout.', 409);
  const quote = quoteCheckout(body.kind, code, offers[body.kind].cents);
  need(quote.ok, quote.error, 409);
  if (body.kind === 'sample') need(body.withdrawal === 'yes', 'Confirm the custom-sample withdrawal notice before payment.');
  return {
    shippingCents: quote.shippingCents, taxCents: quote.taxCents, shipCountry: quote.country,
    consent: body.marketingConsent === 'yes' ? 1 : 0
  };
}
function completeStoreOrder(order, delivery, source) {
  if (order.status==='paid' || order.status==='shipped') return;
  need(['pending','expired','failed'].includes(order.status),'Order is no longer payable.',409);
  let projectId = null;
  if (order.kind==='sample') {
    const selected = JSON.parse(order.configuration);
    const product = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
    const p = inquiry({company:delivery.name,email:delivery.email,category:selected.summary.split(' · ')[0],
      quantity:selected.qty===500?'500+ pcs':selected.qty+' pcs',market:delivery.country,service:'ODM',
      intent:'bulk',brief:selected.summary+'\nIndicative bulk price '+product.format(selected.min/100)+'–'+
        product.format(selected.max/100)+' per piece. Store order '+order.id+'.'});
    const quote = { version:1,service:order.amount,shipping:order.shipping_cents||0,cents:order.amount,currency:'USD',
      deliverables:'One physical sample from the selected base pattern',revisions:1,ownership:'As confirmed in the project scope',
      credit:true,terms:'Up to USD 299 of this sample fee is credited on a later bulk order of 50 or more pieces of the same silhouette in this project. Shipping collected at checkout is not credited. Confirm artwork and specifications before sampling.',issued:now(),accepted:now() };
    run('UPDATE projects SET detail=? WHERE id=?',JSON.stringify({storeOrder:order.id,
      configuration:selected,sampleQuotes:[quote]}),p.id);
    issue(p,'sample',order.amount,'USD',1,'Custom Sample Pack · '+order.id);
    update(p,'store','sample_due','Store sample pack confirmed',false);
    payable(p,active(p.id,'sample'),'store',source,order.amount,'USD');
    projectId=p.id;
  }
  run("UPDATE store_orders SET status='paid',delivery=?,project=? WHERE id=?",JSON.stringify(delivery),projectId,order.id);
  queueOrderReceipt(order, delivery, projectId);
}
function stripeDelivery(session, order) {
  const shipping = session.collected_information?.shipping_details || session.shipping_details;
  const customer = session.customer_details;
  const emailAddress = field(customer?.email,'Stripe customer email');
  const name = field(shipping?.name || customer?.name,'Shipping name');
  const country = shipping?.address?.country;
  need(destinations.includes(country),'Unsupported shipping destination.',409);
  return { name,email:emailAddress,country,address:JSON.stringify(shipping.address), reference:order.id };
}

function stripePayment(order, intent) {
  need(typeof intent==='string' && /^pi_[\w]+$/.test(intent),'Missing Stripe PaymentIntent.',409);
  run('INSERT OR IGNORE INTO store_stripe_payments(order_id,intent) VALUES(?,?)',order.id,intent);
  const payment=get('SELECT * FROM store_stripe_payments WHERE order_id=?',order.id);
  need(payment?.intent===intent,'Stripe PaymentIntent does not match this order.',409);
  return payment;
}
function applyStoreRefund(order,payment) {
  if (!order.project || payment.refunded<=payment.applied_refund) return;
  const p=load(order.project,true);
  const bill=bills(p.id).find(b=>b.stage==='sample' && b.reference==='STRIPE-'+order.provider_id);
  const original=bill && get("SELECT id FROM ledger WHERE kind='receipt' AND source=?",bill.reference);
  need(original,'Original Stripe receipt is missing.',409);
  const delta=payment.refunded-payment.applied_refund;
  const ref='STRIPE-REFUND-'+payment.intent+'-'+payment.refunded;
  record(p,bill,'refund',-delta,'USD',ref,original.id);
  record(p,bill,'allocation_reversal',-delta,'USD','REV-'+ref,original.id);
  issueException(p,bill,'Stripe refund recorded','Review sample and bulk credit before resuming work · '+ref,'stripe');
  run('UPDATE store_stripe_payments SET applied_refund=? WHERE order_id=?',payment.refunded,order.id);
}
function processStoreStripeEvent(event,mode) {
  const terminal=['checkout.session.expired','checkout.session.async_payment_failed'];
  const fulfilled=['checkout.session.completed','checkout.session.async_payment_succeeded'];
  const object=event.data?.object;
  if (!object) return;
  if (event.type==='charge.refunded') {
    const payment=get('SELECT * FROM store_stripe_payments WHERE intent=?',String(object.payment_intent || ''));
    const ref=payment?.order_id || object.metadata?.store_order_id;
    if (typeof ref!=='string' || !/^FORM-[A-F0-9]{16}$/.test(ref)) return;
    const order=get('SELECT * FROM store_orders WHERE id=?',ref);
    need(order?.mode===mode && object.currency==='usd' && object.amount===orderCharge(order) &&
      Number.isSafeInteger(object.amount_refunded) && object.amount_refunded>0 && object.amount_refunded<=orderCharge(order),
      'Stripe refund does not match this order.',409);
    const attached=stripePayment(order,object.payment_intent);
    if (object.amount_refunded<=attached.refunded) return;
    run('UPDATE store_stripe_payments SET refunded=? WHERE order_id=?',object.amount_refunded,order.id);
    applyStoreRefund(order,{...attached,refunded:object.amount_refunded});
    return;
  }
  if (!terminal.includes(event.type) && !fulfilled.includes(event.type)) return;
  const ref=object.metadata?.store_order_id;
  if (typeof ref!=='string' || !/^FORM-[A-F0-9]{16}$/.test(ref)) return;
  const order=get('SELECT * FROM store_orders WHERE id=?',ref);
  need(order && order.mode===mode && object.mode==='payment' && object.client_reference_id===order.id &&
    (mode==='test' ? /^cs_test_/ : /^cs_live_/).test(object.id || '') &&
    (!order.provider_id || order.provider_id===object.id) &&
    object.currency==='usd' && object.amount_total===orderCharge(order),'Stripe session does not match this order.',409);
  if (terminal.includes(event.type)) {
    if (order.status==='pending' && object.payment_status!=='paid') {
      run("UPDATE store_orders SET status=?, provider_id=? WHERE id=?",
        event.type==='checkout.session.expired'?'expired':'failed',object.id,order.id);
    }
    return;
  }
  if (object.payment_status!=='paid') return;
  const payment=stripePayment(order,object.payment_intent);
  if (!order.provider_id) run('UPDATE store_orders SET provider_id=? WHERE id=?',object.id,order.id);
  completeStoreOrder(order,stripeDelivery(object,order),'STRIPE-'+object.id);
  applyStoreRefund(get('SELECT * FROM store_orders WHERE id=?',order.id),payment);
  if (event.livemode === true && mode === 'live') {
    const total = orderCharge(order);
    run('INSERT OR IGNORE INTO purchase_events(id,order_id,amount,currency,transaction_id,livemode,created) VALUES(?,?,?,?,?,?,?)',
      'purchase:'+object.id, order.id, total, 'usd', object.id, 1, now());
    if (order.marketing_consent) purchaseQueue.push({
      value: total/100, currency:'USD', transactionId: object.id, livemode: true
    });
  }
}

async function buffer(req, limit = 32000) {
  const chunks = [];
  let length = 0;
  need(Number(req.headers['content-length'] || 0) <= limit,'Request too large.',413);
  for await (const chunk of req) {
    length += chunk.length;
    need(length <= limit,'Request too large.',413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(req) {
  need(req.headers['content-type']?.split(';')[0] === 'application/json','Expected JSON.',415);
  const raw = await buffer(req);
  let value;
  try { value=JSON.parse(raw); } catch { need(false,'Invalid JSON.'); }
  need(value && typeof value === 'object' && !Array.isArray(value),'Expected a JSON object.');
  return value;
}
const pdfLimit=10*1024*1024;
async function inquiryPayload(req) {
  const type=String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data\s*;/i.test(type)) return {fields:await json(req)};
  const raw=await buffer(req,pdfLimit+32000);
  let form;
  try { form=await new Response(raw,{headers:{'Content-Type':type}}).formData(); }
  catch { need(false,'Could not read the inquiry form. Please try again.'); }
  const files=form.getAll('designPdf');
  need(files.length <= 1,'Attach one PDF per inquiry.');
  form.delete('designPdf');
  const fields=Object.fromEntries(form);
  if (!files.length) return {fields};
  const file=files[0];
  need(file instanceof File,'Select a PDF file.');
  if (!file.name && !file.size) return {fields};
  need(file.size<=pdfLimit,'PDF must be 10 MB or less.',413);
  const filename=file.name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g,'').trim();
  need(/\.pdf$/i.test(filename) && filename.length<=160 &&
    ['','application/pdf','application/octet-stream'].includes(file.type),'Upload a PDF file.');
  const content=Buffer.from(await file.arrayBuffer());
  need(content.subarray(0,5).toString('ascii')==='%PDF-' &&
    /%%EOF[\s\x00]*$/.test(content.subarray(-1024).toString('latin1')),'The attachment is not a readable PDF file.');
  return {fields,design:{filename,content}};
}
const assets = new Map(Object.entries({
  '/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','application/javascript; charset=utf-8'],
  '/track.js':['track.js','application/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8'],
  '/streetwear.css':['streetwear.css','text/css; charset=utf-8'],
  '/catalog.js':['catalog.js','application/javascript; charset=utf-8'],
  '/store.js':['store.js','application/javascript; charset=utf-8'],
  '/shipping.js':['shipping.js','application/javascript; charset=utf-8'],
  '/consent.js':['consent.js','application/javascript; charset=utf-8'],
  '/street-hero.png':['street-hero.png','image/png'],
  '/street-catalog.png':['street-catalog.png','image/png'],
  '/street-textures.png':['street-textures.png','image/png'],
  '/street-hero-768.jpg':['street-hero-768.jpg','image/jpeg'],
  '/street-hero-1448.jpg':['street-hero-1448.jpg','image/jpeg'],
  '/street-catalog.jpg':['street-catalog.jpg','image/jpeg'],
  '/street-textures.jpg':['street-textures.jpg','image/jpeg'],
  '/atelier.jpg':['atelier.jpg','image/jpeg']
}));
const configuredPort = Number(process.env.PORT || 4173);
const paymentMode = process.env.AIRWALLEX_MODE || 'mock';
need(['mock','sandbox'].includes(paymentMode),'This local app supports mock and sandbox modes.');
const accessCode = process.env.OEM_STAFF_CODE || randomBytes(6).toString('hex');
const company = {
  name:process.env.OEM_SELLER_NAME || '',
  chineseName:process.env.OEM_SELLER_CHINESE_NAME || '',
  brn:process.env.OEM_SELLER_BRN || '',
  address:process.env.OEM_SELLER_ADDRESS || '',
  email:process.env.OEM_SELLER_EMAIL || '',
  production:process.env.OEM_PRODUCTION_LOCATION || '',
  factory:process.env.OEM_FACTORY_NAME || ''
};
const replyWithin = process.env.OEM_REPLY_WITHIN || 'We reply within 2 business days, Hong Kong time.';
const transfer = { beneficiary:process.env.OEM_BANK_BENEFICIARY || '',
  instructions:process.env.OEM_BANK_INSTRUCTIONS || '' };
let localUrl = 'http://127.0.0.1:'+configuredPort;
let trackingWindow={ start:0, count:0 };
function checkTrackingLimit() {
  const time=Date.now();
  if (time-trackingWindow.start>=60000) trackingWindow={start:time,count:0};
  trackingWindow.count++;
  need(trackingWindow.count<=20,'Too many status checks. Please try again in a minute.',429);
}
const emailDigest=(value)=>createHash('sha256').update(value.trim().toLowerCase()).digest();
function load(key, staff) {
  const p = staff ? get('SELECT * FROM projects WHERE id=?',key) : get('SELECT * FROM projects WHERE token=?',key);
  need(p,'Project not found.',404);
  return p;
}
function authorize(req) {
  const expected = Buffer.from('Bearer '+accessCode);
  const actual = Buffer.from(req.headers.authorization || '');
  need(actual.length === expected.length && timingSafeEqual(expected,actual),'Enter the local workbench code.',401);
  const role = req.headers['x-oem-role'];
  need(roles.includes(role),'Select a workbench role.',403);
  return role;
}
const server = createServer(async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  const send = (value,status=200) => {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
  };
  try {
    const { port } = server.address();
    const host = req.headers.host;
    if (isProduction()) {
      const origin = new URL(process.env.OEM_PUBLIC_ORIGIN);
      const names = new Set([origin.host, origin.hostname]);
      if (!origin.port) {
        names.add(origin.hostname+':443');
        names.add(origin.hostname+':80');
      }
      need(names.has(host), 'Unknown host.', 403);
      if (req.headers.origin) need(req.headers.origin === origin.origin, 'Unexpected origin.', 403);
    } else {
      need(['127.0.0.1:'+port,'localhost:'+port].includes(host),'Local demo only.',403);
      if (req.headers.origin) need(req.headers.origin === 'http://'+host,'Unexpected origin.',403);
    }
    const { pathname } = new URL(req.url,localUrl);
    if (req.method === 'GET' && legalPaths.has(pathname)) {
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      res.end(legalDocument(pathname, company, replyWithin));
      return;
    }
    if (req.method === 'GET' && assets.has(pathname)) {
      const [asset,type] = assets.get(pathname);
      if (asset.startsWith('street-') && type==='image/jpeg') res.setHeader('Cache-Control','public, max-age=86400');
      res.writeHead(200,{'Content-Type':type});
      res.end(readFileSync(new URL('./public/'+asset,import.meta.url)));
      return;
    }
    if (req.method === 'GET' && pathname === '/api/config') {
      return send({
        paymentMode, company, storeMode:stripeMode(), swatchCountries:shippingCountries('swatch'), pricebook,
        allowDemo:!isProduction(), replyWithin,
        quoteEnv:{
          OEM_SHIPPING_RATES:process.env.OEM_SHIPPING_RATES || '',
          OEM_TAX_RATES:process.env.OEM_TAX_RATES || '',
          OEM_PRODUCTION_LOCATION:process.env.OEM_PRODUCTION_LOCATION || '',
          OEM_SHIP_ORIGIN:process.env.OEM_SHIP_ORIGIN || ''
        },
        pixels:{
          meta:process.env.META_PIXEL_ID || '',
          google:process.env.GA_MEASUREMENT_ID || '',
          tiktok:process.env.TIKTOK_PIXEL_ID || ''
        }
      });
    }
    if (req.method==='POST' && pathname==='/api/projects/track') {
      checkTrackingLimit();
      const body=await json(req);
      const number=field(body.number,'Project number',25).toUpperCase();
      const email=field(body.email,'Project email');
      const eligible=/^(FL-\d{4}-\d{4}-\d{4}|OEM-[A-F0-9]{8})$/.test(number);
      const project=eligible ? get('SELECT * FROM projects WHERE id=?',number) : null;
      const expected=project ? JSON.parse(project.buyer).email : '';
      const matches=timingSafeEqual(emailDigest(email),emailDigest(expected));
      need(project && matches,'No project matches that number and email. Check your confirmation message.',404);
      const events=all('SELECT label, created FROM audit WHERE project=? ORDER BY id',project.id);
      return send(trackingView(project,events,Boolean(openIssues(project.id).length),company.email));
    }
    if (req.method === 'POST' && pathname === '/api/store/checkout') {
      const body = await json(req);
      const mode = stripeMode();
      const order = atomic(() => createOrder(body,mode));
      need(order.mode===mode,'Start a new checkout for the current payment mode.',409);
      let checkoutUrl = '/#order/'+order.id;
      if (mode!=='mock' && order.status==='pending') {
        need(Date.now()-Date.parse(order.created)<23*3600000,'This checkout has expired. Start a new order.',409);
        checkoutUrl = order.checkout_url;
        if (!checkoutUrl) {
          const stripe = await createStripeCheckout(order,process.env.STRIPE_RETURN_ORIGIN || (isProduction() ? localUrl : 'http://'+host));
          atomic(() => {
            const current = get('SELECT provider_id FROM store_orders WHERE id=?',order.id);
            need(!current.provider_id || current.provider_id===stripe.providerId,'Checkout session changed.',409);
            run('UPDATE store_orders SET provider_id=?, checkout_url=? WHERE id=?',stripe.providerId,stripe.url,order.id);
          });
          checkoutUrl = stripe.url;
        }
      }
      return send({id:order.id,checkoutUrl,mode},201);
    }
    const receipt = pathname.match(/^\/api\/store\/orders\/(FORM-[A-F0-9]{16})(\/simulate|\/purchase)?$/);
    if (receipt) {
      const order = storeFromRequest(req,receipt[1]);
      if (req.method==='GET' && receipt[2]==='/purchase') {
        if (order.mode !== 'live') return send({purchase:null});
        const row = get('SELECT amount, currency, transaction_id, livemode FROM purchase_events WHERE order_id=?', order.id);
        if (!row) return send({purchase:null});
        return send({purchase:{value:row.amount/100, currency:row.currency.toUpperCase(), transactionId:row.transaction_id, livemode:row.livemode===1}});
      }
      if (req.method==='GET' && !receipt[2]) return send(orderView(order));
      if (req.method==='POST' && receipt[2]==='/simulate') {
        need(order.mode==='mock' && stripeMode()==='mock','Simulation is unavailable in Stripe mode.',403);
        const body = await json(req);
        const email = field(body.email,'Email');
        need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'Enter a valid email.');
        need(destinations.includes(body.country),'Choose an eligible shipping destination.');
        const delivery = {email,name:field(body.name,'Name or brand'),country:body.country,reference:order.id};
        return send(atomic(() => {
          const current = get('SELECT * FROM store_orders WHERE id=?',order.id);
          completeStoreOrder(current,delivery,'STRIPE-MOCK-'+order.id);
          return orderView(get('SELECT * FROM store_orders WHERE id=?',order.id));
        }));
      }
    }
    if (req.method === 'POST' && pathname === '/api/stripe/webhook') {
      const mode = stripeMode();
      need(mode!=='mock','Stripe webhook is not enabled.',404);
      const event = verifyStripeCheckout(await buffer(req),req.headers['stripe-signature']);
      atomic(() => {
        if (get('SELECT id FROM provider_events WHERE id=?','stripe:'+event.id)) return;
        processStoreStripeEvent(event,mode);
        run('INSERT INTO provider_events VALUES(?,?)','stripe:'+event.id,now());
      });
      return send({received:true});
    }
    if (req.method === 'POST' && pathname === '/api/airwallex/webhook') {
      need(paymentMode === 'sandbox','Sandbox mode is not enabled.',404);
      const { verifyAirwallexEvent } = await import('./airwallex.js');
      const raw = await buffer(req);
      let event;
      try { event = verifyAirwallexEvent(raw,req.headers); }
      catch { need(false,'Invalid payment notification.',400); }
      if (event.name !== 'payment_intent.succeeded') return send({ received:true });
      atomic(() => {
        if (get('SELECT id FROM provider_events WHERE id=?',event.id)) return;
        const bill = get('SELECT * FROM bills WHERE id=? AND intent=?',event.merchantOrderId,event.paymentIntentId);
        need(bill?.stage === 'sample','Payment intent is not associated with a sample invoice.',409);
        need(event.status === 'SUCCEEDED' && Number.isSafeInteger(event.amountMinor) && event.amountMinor > 0 &&
          /^[A-Z]{3}$/.test(event.currency || ''),'Invalid successful payment payload.',400);
        const p = load(bill.project,true);
        payable(p,bill,'airwallex','AIRWALLEX-'+event.paymentIntentId,event.amountMinor,event.currency);
        run('INSERT INTO provider_events VALUES(?,?)',event.id,now());
      });
      return send({ received:true });
    }
    if (req.method === 'POST' && pathname === '/api/inquiries') {
      const {fields,design}=await inquiryPayload(req);
      const p = atomic(() => {
        const project=inquiry(fields);
        if (design) run('INSERT INTO inquiry_designs VALUES(?,?,?)',project.id,design.filename,design.content);
        return project;
      });
      return send({...projectView(p),token:p.token},201);
    }
    if (req.method === 'POST' && pathname === '/api/admin/demo') {
      if (isProduction()) need(false,'Not found.',404);
      authorize(req);
      const p = atomic(demo);
      return send({ id:p.id },201);
    }
    if (req.method === 'GET' && pathname === '/api/admin') {
      authorize(req);
      const projects = all('SELECT * FROM projects ORDER BY created DESC').map(p => projectView(p,true));
      const orders=all("SELECT * FROM store_orders WHERE status IN ('paid','shipped') ORDER BY created DESC").map(order=>orderView(order,true));
      return send({ projects, stats:stats(projects), orders });
    }
    const shipStore=pathname.match(/^\/api\/admin\/store\/(FORM-[A-F0-9]{16})$/);
    if (req.method==='POST' && shipStore) {
      need(authorize(req)==='owner','Select the owner role to release shipments.',403);
      const body=await json(req);
      return send(atomic(() => {
        const order=get('SELECT * FROM store_orders WHERE id=?',shipStore[1]);
        need(order?.kind==='swatch' && order.status==='paid','Swatch order is not ready to ship.',409);
        need(!get('SELECT refunded FROM store_stripe_payments WHERE order_id=?',order.id)?.refunded,'Refunded orders are held from shipment.',409);
        const tracking=field(body.tracking,'DHL tracking reference');
        run("UPDATE store_orders SET status='shipped', tracking=? WHERE id=?",tracking,order.id);
        return orderView(get('SELECT * FROM store_orders WHERE id=?',order.id),true);
      }));
    }
    const checkout = pathname.match(/^\/api\/buyer\/([\w-]+)\/checkout$/);
    if (req.method === 'POST' && checkout) need(false,'Not found.',404);
    const download=pathname.match(/^\/api\/(admin|buyer)\/([\w-]+)\/design-pdf$/);
    if (req.method==='GET' && download) {
      const staff=download[1]==='admin';
      if (staff) authorize(req);
      const project=load(download[2],staff);
      const file=get('SELECT filename, content FROM inquiry_designs WHERE project=?',project.id);
      need(file,'No PDF attached to this project.',404);
      const filename=encodeURIComponent(file.filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
      res.writeHead(200,{'Content-Type':'application/pdf',
        'Content-Disposition':"attachment; filename=\"design.pdf\"; filename*=UTF-8''"+filename,
        'Content-Length':file.content.length});
      res.end(file.content);
      return;
    }
    const projectRoute = pathname.match(/^\/api\/(admin|buyer)\/([\w-]+)$/);
    if (projectRoute && ['GET','POST'].includes(req.method)) {
      const [, kind,key] = projectRoute;
      const staff = kind === 'admin';
      const actor = staff ? authorize(req) : 'buyer';
      if (req.method === 'GET') return send(projectView(load(key,staff),staff));
      const body = await json(req);
      return send(atomic(() => action(load(key,staff),body,actor)));
    }
    need(false,'Not found.',404);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    send({error:status === 500 ? 'Unexpected server error.' : err.message},status);
  }
});
function refuseProductionMisconfig() {
  if (!isProduction()) return;
  const problems = [];
  if (stripeMode() !== 'live') problems.push('STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and STRIPE_LIVE=true (mock checkout is refused)');
  if (!String(process.env.OEM_SELLER_EMAIL || '').trim()) problems.push('OEM_SELLER_EMAIL');
  if (!smtpConfig().configured) problems.push('SMTP_HOST and SMTP_FROM or OEM_SELLER_EMAIL');
  let origin;
  try { origin = new URL(process.env.OEM_PUBLIC_ORIGIN || ''); } catch { origin = null; }
  if (!origin || origin.protocol !== 'https:') problems.push('OEM_PUBLIC_ORIGIN starting with https://');
  const bind = process.env.OEM_BIND_HOST || '0.0.0.0';
  if (['127.0.0.1','localhost','::1'].includes(bind)) problems.push('a public bind host (refusing 127.0.0.1-only)');
  if (problems.length) {
    process.stderr.write('Refusing to start: '+problems.join('; ')+'\n');
    process.exit(1);
  }
}
refuseProductionMisconfig();
server.listen(configuredPort, isProduction() ? (process.env.OEM_BIND_HOST || '0.0.0.0') : '127.0.0.1', () => {
  const port = server.address().port;
  localUrl = isProduction() ? process.env.OEM_PUBLIC_ORIGIN.replace(/\/$/, '') : 'http://127.0.0.1:'+port;
  if (isProduction()) {
    console.log('Formline '+localUrl);
    console.log('Stripe webhook '+localUrl+'/api/stripe/webhook');
  } else {
    console.log('Local demo '+localUrl);
    console.log('Workbench access code '+accessCode);
  }
});

