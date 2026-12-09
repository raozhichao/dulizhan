export const products = [
  { id:'hoodie', name:'Boxy Heavyweight Hoodie', number:'01', fabric:'French terry. Fibre content is confirmed on the sample, not on this page.', weights:[460,500,600], standard:500, fit:'Wide drop shoulder, short body and a structured double-layer hood without drawcord.', finish:'Acid wash · puff print · sleeve embroidery', range:[1950,2300] },
  { id:'tee', name:'Oversized Heavyweight Tee', number:'02', fabric:'Jersey. Fibre content is confirmed on the sample, not on this page.', weights:[260,300,320], standard:300, fit:'Wide boxy body with a dropped shoulder and a rib collar.', finish:'Snow wash · high-density screen print · distressed neck', range:[1400,1725] },
  { id:'zip', name:'Vintage Zip-Up Hoodie', number:'03', fabric:'Fleece or French terry. Fibre content and zipper are confirmed on the sample, not on this page.', weights:[450,500], standard:450, fit:'Roomy zip-up with a vintage edge finish.', finish:'Enzyme wash · contrast panels · chenille appliqué', range:[2200,2650] },
  { id:'sweats', name:'Flared / Baggy Sweatpants', number:'04', fabric:'Knit. Fibre content is confirmed on the sample, not on this page.', weights:[450,500], standard:450, fit:'Draped leg with a slight flare or cinched hem. Coordinate fabric with a hoodie to build a set.', finish:'Matching wash · embroidery · custom label', range:[1775,2150] },
  { id:'waffle', name:'Heavy Waffle Knit Long Sleeve', number:'05', fabric:'Waffle knit. Fibre content is confirmed on the sample, not on this page.', weights:[350,400], standard:350, fit:'Relaxed thermal layer with visible waffle texture and room through the body.', finish:'Pigment dye · woven hem label', range:[1550,1910] }
];
export const washes = {
  solid:{name:'Solid',add:0}, enzyme:{name:'Enzyme Wash',add:85}, acid:{name:'Acid Wash',add:145},
  pigment:{name:'Pigment Dye',add:120}, sun:{name:'Sun-faded Wash',add:175}
};
export const logos = {
  screen:{name:'Screen Print',add:0}, puff:{name:'Puff Print',add:130},
  embroidery:{name:'Embroidery',add:155}, label:{name:'Blank + Custom Neck Label',add:-65}
};
export const tiers = {50:{name:'50 pcs',add:300},100:{name:'100 pcs',add:125},300:{name:'300 pcs',add:0},500:{name:'500+ pcs',add:-125}};
export const offers = {
  sample:{name:'Custom Sample Pack', cents:29900},
  swatch:{name:'Fabric & Wash Swatch Box', cents:5900}
};
export const destinations = ['US','CA','GB','AT','BE','DK','FI','FR','DE','IE','IT','LU','NL','PT','ES','SE'];
export const swatchGroups = [
  { name:'Base fabrics', samples:['260 GSM combed jersey','300 GSM combed jersey','350 GSM waffle knit',
    '400 GSM waffle knit','450 GSM brushed fleece','500 GSM cotton French terry','600 GSM cotton French terry'] },
  { name:'Wash and dye', samples:['Solid charcoal','Enzyme-washed black','Acid-washed charcoal','Snow-washed grey',
    'Pigment-dyed slate','Sun-faded black','Distressed washed jersey'] },
  { name:'Print and trims', samples:['High-density screen print','Raised puff print','Chenille embroidery','Custom woven neck label'] }
];
export const swatchCount = swatchGroups.reduce((count,group)=>count+group.samples.length,0);
export const sampleSizes = ['XS','S','M','L','XL','2XL','3XL','Custom size'];
export function estimate(config, pricebook = null) {
  const product = products.find(p=>p.id === config?.style);
  const gsm = Number(config?.gsm);
  const qty = Number(config?.qty);
  const wash = config?.wash;
  const logo = config?.logo;
  if (!product?.weights.includes(gsm) || !Object.hasOwn(washes,wash) ||
      !Object.hasOwn(logos,logo) || !Object.hasOwn(tiers,qty)) {
    throw new Error('Choose a valid silhouette, fabric weight, wash, logo and quantity.');
  }
  const adjustment = Math.round((gsm-product.standard)*1.25)+washes[wash].add+logos[logo].add+tiers[qty].add;
  const key=[product.id,gsm,wash,logo,qty].join('/');
  const range=pricebook===null ? [product.range[0]+adjustment,product.range[1]+adjustment] :
    Object.hasOwn(pricebook.ranges,key) ? pricebook.ranges[key] : null;
  return {
    style:product.id,gsm,qty,wash,logo,min:range?.[0] ?? null,max:range?.[1] ?? null,
    ...(pricebook ? {pricingVersion:pricebook.version} : {}),
    summary:product.name+' · '+gsm+' GSM · '+washes[wash].name+' · '+logos[logo].name+' · '+tiers[qty].name
  };
}

