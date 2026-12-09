import { shipOrigin, shippingTable, SHIPPING_RECORD_DATE } from './public/shipping.js';

export const legalPaths = new Set(['/privacy','/terms','/shipping','/returns','/cancellation','/withdrawal']);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = (cents) => 'USD '+(cents/100).toFixed(2);

function sellerBlock(company, reply) {
  const named = [company.name, company.chineseName].filter(Boolean).join(' · ');
  const lines = [named, company.brn && 'BRN '+company.brn, company.address, company.email, reply && 'Replies: '+reply]
    .filter(Boolean);
  if (!named && !company.email) {
    return '<p>The legal name, registration number and address are not published on this site. They appear on the home page only after they are set from the operator’s own records. A blank company block is not a named seller.</p>';
  }
  return '<p><strong>Seller on this site.</strong> '+esc(lines.join(' · '))+'</p>';
}
function shell(title, company, reply, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>'+esc(title)+' | Formline</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/streetwear.css"></head>'+
    '<body data-consent="page"><header class="top"><div class="wrap nav"><a class="brand" href="/#home"><span class="mark" aria-hidden="true">F</span> FORMLINE</a>'+
    '<nav aria-label="Legal"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/shipping">Shipping</a><a href="/returns">Returns</a>'+
    '<a href="/cancellation">Cancellation</a><a href="/withdrawal">Withdrawal</a></nav></div></header><main class="wrap legal"><h1>'+esc(title)+'</h1>'+
    sellerBlock(company, reply)+body+'</main><footer class="footer"><div class="wrap"><a class="plain-link" href="/#home">Back to Formline</a>'+
    '<button class="plain-link" type="button" id="privacy-choices">Privacy choices</button></div></footer>'+
    '<script type="module" src="/consent.js"></script></body></html>';
}
function rateRows() {
  const origin = shipOrigin(process.env) === 'HK' ? 'Hong Kong' : 'mainland China';
  const rows = Object.entries(shippingTable(process.env)).map(([country, cents]) =>
    '<tr><td>'+esc(country)+'</td><td>'+money(cents)+'</td></tr>').join('');
  return '<p>Default ship-from for the recorded table: '+origin+'. Figures below are the '+SHIPPING_RECORD_DATE+
    ' DHL Express public base rate for 0.5 kg, unless <code>OEM_SHIPPING_RATES</code> replaces them. Fuel and remote-area surcharges are not in that record.</p>'+
    '<table class="rate-table"><thead><tr><th>Destination</th><th>Shipping charged at checkout</th></tr></thead><tbody>'+rows+'</tbody></table>';
}
const pages = {
  '/privacy'(company, reply) {
    return shell('Privacy', company, reply, `
      <p>This page describes the personal data the Formline storefront stores. The controller is the legal seller published on the home page. If that name is blank, the site is not presenting a named controller and you should not treat the form as a completed privacy notice for a specific company.</p>
      <h2>What the inquiry form collects</h2>
      <ul>
        <li>Company or brand</li>
        <li>Email</li>
        <li>Service (OEM, ODM, or not sure yet)</li>
        <li>Garment category</li>
        <li>Estimated quantity</li>
        <li>Destination country</li>
        <li>Project brief</li>
        <li>Optional reference link</li>
        <li>Optional design or tech-pack PDF, one file, 10 MB maximum</li>
      </ul>
      <p>We use those fields to answer the inquiry, prepare a quote, and, if you pay for a sample or swatch box, to perform that order and keep a record of it. The PDF is stored in the project database. It is available from your private project link and to staff who open that project. It is not given a public address.</p>
      <h2>How long we keep it</h2>
      <p>Inquiry records, including the optional PDF, are kept for 24 months after the last activity on the project. A paid order or invoice can be kept longer so the seller can meet accounting duties. You can email the published seller address and ask us to delete an inquiry that is not part of a paid order. This site does not run an automatic deletion job; deletion is done from that request.</p>
      <h2>Checkout and this browser</h2>
      <p>Sample and swatch checkout send you to Stripe to pay by card. Stripe’s own notice covers the card form. We store the order, the shipping destination, and the delivery details Stripe confirms. A receipt key stays in this browser’s local storage so you can reopen the receipt on the same browser. That storage is necessary for the order. It is not a marketing cookie.</p>
      <h2>Marketing tags</h2>
      <p>Marketing and analytics storage is off until you opt in. For visitors who appear to be in the EU or the UK, the choice starts as rejected. Meta, Google, TikTok and tag-manager scripts are not loaded before you allow marketing. A purchase event is sent only after a live Stripe webhook confirms the payment, and only if marketing was allowed. Mock receipts and local storage are not reported as purchases.</p>
      <h2>California</h2>
      <p>We collect the categories listed above to respond to you and to complete orders you place. We do not sell personal information. To ask about access or deletion, email the seller address published on the home page.</p>
      <p>We reply within the time stated next to that email address. ${esc(reply)}</p>`);
  },
  '/terms'(company, reply) {
    return shell('Terms', company, reply, `
      <p>The contracting seller is the legal name, registration number and address published on the home page. If those fields are blank, this website is not offering a contract in the name of a company.</p>
      <p>Catalog ranges for the five silhouettes are ex-works estimates in US dollars. They exclude freight, duties and tax. They are not an offer you can accept by clicking, and there is no buy button at the per-piece estimate.</p>
      <p>Two fixed offers can be paid by card: the Custom Sample Pack at USD 299, and the Fabric &amp; Wash Swatch Box at USD 59. Shipping is a separate line. Tax is added only when a destination rate is configured, and EU and UK checkouts stay closed until that VAT rate is set so the total before payment includes it.</p>
      <p>Up to USD 299 of the sample fee is credited on a later bulk order of 50 or more pieces of the same silhouette in that project. The credit is shown on the production quote before you accept it. It does not reduce the sample payment. Shipping is not credited.</p>
      <p>Bulk production is an inquiry. The site does not take a card payment or a transfer for bulk orders. A production quote is binding only when both sides accept that version. Lead time is whatever that accepted quote states. This site does not promise a number of days to a first sample.</p>
      <p>Garment images on the site are generated illustrations unless a caption says otherwise. Fibre content, hardware brands and finished weight are confirmed on the physical sample, not by the illustration.</p>
      <p>${esc(reply)}</p>`);
  },
  '/shipping'(company, reply) {
    return shell('Shipping', company, reply, `
      <p>The USD 299 sample pack and the USD 59 swatch box do not include delivery. DHL is not included in either price. Checkout adds a shipping line for the destination you choose.</p>
      ${rateRows()}
      <p>Online checkout is limited to destinations in that table. Swatch checkout in live mode is also limited to the countries listed in <code>OEM_SWATCH_DHL_COUNTRIES</code>. Other destinations can be discussed on an inquiry. We do not show those destinations as free shipping.</p>
      <p>The recorded amount is a 0.5 kg base rate. If a packed sample or swatch box exceeds 0.5 kg, or the carrier invoice adds fuel or a remote-area charge, we email you the difference and do not dispatch until you accept it.</p>
      <p>Bulk estimates are ex works. Freight for bulk is quoted on the production quote, not collected on this website.</p>
      <p>We do not publish a transit time. Duties and import tax collected by the carrier on delivery are separate from the shipping line, except for VAT we have added at checkout when a rate is configured.</p>
      <p>${esc(reply)}</p>`);
  },
  '/returns'(company, reply) {
    return shell('Returns', company, reply, `
      <p>If a swatch box or sample is materially not what we confirmed, email the seller and we will repair, replace or refund the goods price you paid.</p>
      <p>The swatch box is a standard good. You can change your mind under the withdrawal notice for 14 days after you receive it.</p>
      <p>A custom sample is made to the specification you submit. A preference about fit after you have confirmed that specification is not a fault. The withdrawal notice explains when the sample fee can still be refunded.</p>
      <p>Catalog estimates are not orders, so there is nothing to return against them. Bulk returns follow the production quote both sides accepted. This site does not take bulk payment.</p>
      <p>${esc(reply)}</p>`);
  },
  '/cancellation'(company, reply) {
    return shell('Cancellation', company, reply, `
      <p>You can leave Stripe Checkout before you pay. No charge is made, and an unpaid checkout expires.</p>
      <p>After you pay for a swatch box, cancellation follows the 14-day withdrawal notice. After you pay for a custom sample, cancellation follows the withdrawal confirmation you gave before payment: you can cancel before we start that sample; once we start it, the sample fee is not refunded except where the sample is materially not what was confirmed.</p>
      <p>An inquiry is not an order. You can email us to close it. A production quote for bulk can be cancelled before you accept it. After both sides accept it, cancellation follows the terms written on that quote. This website does not collect the bulk deposit or the balance.</p>
      <p>${esc(reply)}</p>`);
  },
  '/withdrawal'(company, reply) {
    return shell('Withdrawal', company, reply, `
      <h2>Swatch box</h2>
      <p>The Fabric &amp; Wash Swatch Box is a standard good. If you are a consumer in the EU or the UK, you may withdraw from that purchase within 14 days after the day you receive it, without giving a reason. Email the seller address on the home page and include your order number. We refund the goods price and the standard shipping charged at checkout within 14 days of your notice. We may wait until we receive the box back, or until you show proof of posting. You pay the cost of sending it back unless it is faulty or not what we described.</p>
      <h2>Custom sample pack</h2>
      <p>The Custom Sample Pack is made to your size, colour, artwork and notes. Before payment you confirm that you want that custom sample and that the 14-day withdrawal right ends once we start it. If you email us before we start, we refund the sample fee and any shipping you already paid. After we start the custom sample, the fee is not refunded under the withdrawal right. A sample that is materially not the specification you confirmed is handled on the returns page, not as a change of mind.</p>
      <p>The seller’s name and address on the home page are the identity you can use for a withdrawal notice. ${esc(reply)}</p>`);
  }
};

export function legalDocument(pathname, company, reply) {
  const render = pages[pathname];
  if (!render) return '';
  return render(company, reply || 'We reply within 2 business days, Hong Kong time.');
}
