import { logos, products, washes } from './public/catalog.js';

const phases = [
  ['brief_received','Brief Received','We received your brief and reference material.'],
  ['sample_in_progress','Sample Development','Materials, pattern, fit and decoration are reviewed before the sample is approved.'],
  ['sample_shipped','Sample Shipped','A physical sample was handed to the carrier.'],
  ['sample_approved','Sample Approved','The approved sample is the reference for production.'],
  ['production_in_progress','Bulk Production','Your bulk order is in production.'],
  ['production_completed','Production Completed','Quality control passed. The order is awaiting release.'],
  ['shipped','Shipment Released','The production shipment was released.'],
  ['completed','Project Completed','The agreed project scope is complete.']
];

const nextActions = {
  inquiry:'The team will review your brief and contact you about the next step.',
  sample_quote:'Open your private project to review and confirm the sample quotation.',
  sample_due:'Open your private project to review the sample payment details.',
  sampling:'Check your private project for specification questions or sample updates.',
  sample_review:'Please review the sample once received and send fit or finish feedback.',
  sample_approved:'Confirm whether you want a bulk quote or are closing the sample project.',
  bulk_quote:'Open your private project to review the production quotation.',
  deposit_due:'Check the agreed production deposit instructions in your private project.',
  production:'The studio will confirm when quality control is completed.',
  balance_due:'Open your private project to review the final balance.',
  ready:'The studio will add shipping information when the order is released.',
  shipped:'Track your shipment, then confirm receipt in your private project.',
  sample_complete:'Your sample-only project is complete.',
  complete:'Delivery has been confirmed.'
};

function trackingDetails(carrier, number) {
  if (!carrier || !number) return null;
  const compact=number.replace(/\s/g,'');
  const valid=/^[A-Za-z0-9-]{5,40}$/.test(compact);
  let url;
  if (valid && /\bdhl\b/i.test(carrier)) url='https://www.dhl.com/global-en/home/tracking.html?tracking-id='+encodeURIComponent(compact);
  if (valid && /\bfedex\b/i.test(carrier)) url='https://www.fedex.com/fedextrack/?trknbr='+encodeURIComponent(compact);
  return {carrier,number,...(url?{url}:{})};
}

function phaseFor(state, dispatch) {
  if (['inquiry','sample_quote','sample_due'].includes(state)) return 'brief_received';
  if (state==='sampling') return 'sample_in_progress';
  if (state==='sample_review') return dispatch ? 'sample_shipped' : 'sample_in_progress';
  if (['sample_approved','bulk_quote','deposit_due'].includes(state)) return 'sample_approved';
  if (state==='production') return 'production_in_progress';
  if (['balance_due','ready'].includes(state)) return 'production_completed';
  if (state==='shipped') return 'shipped';
  return 'completed';
}

export function trackingView(project, events, onHold, supportEmail) {
  const buyer=JSON.parse(project.buyer);
  const detail=JSON.parse(project.detail);
  const sample=detail.samples?.at(-1);
  const spec=detail.sampleSpecs?.at(-1);
  const quote=detail.bulkQuotes?.at(-1);
  const dispatch=sample?.dispatch;
  const shipment=detail.shipment;
  const qc=detail.inspections?.at(-1);
  const dateOf=(pattern)=>events.findLast(item=>pattern.test(item.label))?.created;
  const completed=project.state==='sample_complete' || project.state==='complete';
  const phase=phaseFor(project.state,dispatch);
  const currentIndex=phases.findIndex(item=>item[0]===phase);
  const instants={
    brief_received:project.created,
    sample_in_progress:spec?.confirmed || sample?.submitted || dateOf(/^Sample fee received/),
    sample_shipped:dispatch?.shipped,
    sample_approved:sample?.approved,
    production_in_progress:dateOf(/^Production deposit received|^Buyer accepted production quote.*deposit covered/),
    production_completed:qc?.passed && qc.version===quote?.version ? qc.inspected : null,
    shipped:shipment?.released,
    completed:completed ? dateOf(/^Buyer confirmed delivery$|^Sample-only project closed$/) : null
  };
  const etaFor=(value)=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  const estimates={
    sample_in_progress:etaFor(detail.schedule?.sampleComplete),
    sample_shipped:etaFor(dispatch?.estimatedArrival),
    production_in_progress:etaFor(detail.schedule?.productionComplete),
    shipped:etaFor(shipment?.estimatedArrival)
  };
  const sampleOnly=project.state==='sample_complete';
  const timeline=phases.filter(([key])=>!sampleOnly || !['production_in_progress','production_completed','shipped'].includes(key))
    .map(([code,label,description])=>{
      const at=instants[code] || null;
      const index=phases.findIndex(item=>item[0]===code);
      const inCycle=index<=currentIndex || code==='sample_shipped' && index===currentIndex+1;
      const timestamp=inCycle ? at : null;
      const tracking=code==='sample_shipped' && timestamp ? trackingDetails('DHL',dispatch?.tracking) :
        code==='shipped' && timestamp ? trackingDetails(shipment?.carrier,shipment?.tracking) : null;
      return {code,label,description,at:timestamp,estimated:index>=currentIndex?estimates[code] || null:null,
        state:code===phase && !completed?'current':timestamp?'done':index<currentIndex?'unrecorded':'pending',...(tracking?{tracking}:{})};
    });
  const selected=detail.configuration;
  const style=selected && products.find(item=>item.id===selected.style);
  const wash=selected && washes[selected.wash]?.name;
  const logo=selected && logos[selected.logo]?.name;
  const safeSupport=typeof supportEmail==='string' && /^[^\s@?&#<>]+@[^\s@?&#<>]+\.[^\s@?&#<>]+$/.test(supportEmail.trim())
    ? supportEmail.trim():null;
  return {
    number:project.id,
    title:style?style.name+(wash?' – '+wash:''):buyer.category,
    status:{code:onHold?'on_hold':phase,label:onHold?'On Hold':phases[currentIndex][1]},
    estimated:estimates[phase] || null,
    details:{style:style?.name || buyer.category,colour:spec?.colour || null,
      quantity:quote?.accepted?quote.quantity+' pcs':buyer.quantity,
      weight:selected?.gsm ? selected.gsm+' GSM':null,wash:wash || null,logo:logo || null},
    timeline,
    next:onHold?'Contact the studio or reply to your project email for the next step.':nextActions[project.state],
    supportEmail:safeSupport
  };
}

