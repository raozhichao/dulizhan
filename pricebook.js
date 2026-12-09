import { readFileSync } from 'node:fs';
import { estimate } from './public/catalog.js';

export function loadPricebook(file, mode) {
  if (!file) return mode==='live' ? {version:'awaiting-supplier-rates',ranges:{}} : null;
  let input;
  try { input=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')); }
  catch { throw new Error('OEM_PRICEBOOK_FILE must be a readable UTF-8 JSON pricebook.'); }
  if (!input || typeof input.version!=='string' || !/^[A-Za-z0-9._-]{1,60}$/.test(input.version) ||
      !input.ranges || typeof input.ranges!=='object' || Array.isArray(input.ranges)) {
    throw new Error('Pricebook requires version and ranges.');
  }
  const ranges={};
  for (const [key,range] of Object.entries(input.ranges)) {
    const [style,gsm,wash,logo,qty]=key.split('/');
    let selection;
    try { selection=estimate({style,gsm,wash,logo,qty}); }
    catch { throw new Error('Invalid pricebook configuration: '+key); }
    const canonical=[selection.style,selection.gsm,selection.wash,selection.logo,selection.qty].join('/');
    if (key!==canonical || !Array.isArray(range) || range.length!==2 ||
        !range.every(value=>Number.isSafeInteger(value) && value>0 && value<=100000) || range[0]>range[1]) {
      throw new Error('Invalid USD cent range for: '+key);
    }
    ranges[canonical]=range;
  }
  return {version:input.version,ranges};
}

