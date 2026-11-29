// Fill an .xlsx template by editing cell values directly in the sheet XML.
// Everything else in the file — pictures, shapes, merged cells, styles, comments,
// print settings, hidden sheets — is copied through untouched.

import { readZip, writeZip } from './zip.js';

const td = new TextDecoder();
const te = new TextEncoder();

const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescXml = s => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? m[1] : null; };

const colNum = ref => ref.match(/^[A-Z]+/)[0].split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const rowNum = ref => +ref.match(/\d+$/)[0];

// Excel serial numbers (1900 date system).
export const excelDate = d => d.getTime() / 86400000 + 25569; // d = UTC-midnight Date
export const excelTime = (h, m, s = 0) => (h * 3600 + m * 60 + s) / 86400;

/**
 * @param {ArrayBuffer|Uint8Array} template
 * @param {Object<string, Object<string, {type:'string'|'number'|'empty', value?:any}>>} edits  { sheetName: { A1: cell } }
 * @returns {Promise<Uint8Array>}
 */
export async function fillTemplate(template, edits) {
  const entries = await readZip(template);
  const byName = new Map(entries.map(e => [e.name, e]));
  const read = n => { const e = byName.get(n); if (!e) throw new Error(`Template is missing ${n}`); return td.decode(e.data); };
  const write = (n, s) => { byName.get(n).data = te.encode(s); };

  // Sheet name -> part path
  const rels = {};
  for (const m of read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) rels[attr(m[0], 'Id')] = attr(m[0], 'Target');
  let wb = read('xl/workbook.xml');
  const sheets = {};
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const t = rels[attr(m[0], 'r:id')];
    sheets[unescXml(attr(m[0], 'name'))] = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
  }

  for (const [sheet, cells] of Object.entries(edits)) {
    const path = sheets[sheet];
    if (!path) throw new Error(`Sheet "${sheet}" not found in the template`);
    let xml = read(path);
    for (const [ref, cell] of Object.entries(cells)) xml = setCell(xml, ref, cell);
    write(path, xml);
  }

  // Drop cached formula results (they belong to the old claim) and make Excel recalculate on open.
  for (const path of Object.values(sheets)) {
    write(path, read(path).replace(/(<c\b[^>/]*>\s*<f\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/f>))\s*<v>[\s\S]*?<\/v>/g, '$1'));
  }
  if (/<calcPr\b/.test(wb)) {
    wb = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, sc) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${sc}>`);
  } else {
    wb = wb.replace(/(<\/definedNames>|<\/sheets>)(?![\s\S]*<\/definedNames>)/, '$1<calcPr fullCalcOnLoad="1"/>');
  }
  write('xl/workbook.xml', wb);

  // Remove shared strings no longer used, so old claim text doesn't linger inside the file.
  if (byName.has('xl/sharedStrings.xml')) gcSharedStrings(Object.values(sheets), read, write);

  return writeZip(entries);
}

function cellXml(ref, styleAttr, cell) {
  if (cell.type === 'empty' || cell.value == null || cell.value === '') return `<c r="${ref}"${styleAttr}/>`;
  if (cell.type === 'number') {
    if (!Number.isFinite(cell.value)) throw new Error(`${ref}: not a number`);
    return `<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`;
  }
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escXml(cell.value)}</t></is></c>`;
}

function setCell(xml, ref, cell) {
  const re = new RegExp(`<c r="${ref}"([^>/]*)(?:/>|>[\\s\\S]*?</c>)`);
  const m = xml.match(re);
  if (m) {
    const s = attr(m[0].slice(0, m[0].indexOf('>') + 1), 's');
    return xml.replace(re, cellXml(ref, s ? ` s="${s}"` : '', cell));
  }
  // Cell not present: insert into its row (creating the row if needed), keeping column order.
  const r = rowNum(ref), c = colNum(ref);
  const newCell = cellXml(ref, '', cell);
  const rowRe = new RegExp(`<row r="${r}"([^>/]*)(?:/>|>([\\s\\S]*?)</row>)`);
  const rm = xml.match(rowRe);
  if (rm) {
    const inner = rm[2] || '';
    const cells = [...inner.matchAll(/<c r="([A-Z]+\d+)"[^>/]*(?:\/>|>[\s\S]*?<\/c>)/g)];
    const after = cells.find(x => colNum(x[1]) > c);
    const newInner = after ? inner.slice(0, after.index) + newCell + inner.slice(after.index) : inner + newCell;
    return xml.replace(rowRe, `<row r="${r}"${rm[1]}>${newInner}</row>`);
  }
  const rows = [...xml.matchAll(/<row r="(\d+)"/g)];
  const next = rows.find(x => +x[1] > r);
  const newRow = `<row r="${r}">${newCell}</row>`;
  if (next) return xml.slice(0, next.index) + newRow + xml.slice(next.index);
  return xml.replace(/<sheetData\/>/, `<sheetData>${newRow}</sheetData>`).replace(/<\/sheetData>/, `${newRow}</sheetData>`);
}

function gcSharedStrings(sheetPaths, read, write) {
  const sst = read('xl/sharedStrings.xml');
  const items = [...sst.matchAll(/<si>[\s\S]*?<\/si>|<si\/>/g)].map(m => m[0]);
  const sRef = /<c\b([^>/]*\bt="s"[^>/]*)>([\s\S]*?)<\/c>/g;
  const used = new Set();
  let refs = 0;
  for (const p of sheetPaths) for (const m of read(p).matchAll(sRef)) {
    const v = m[2].match(/<v>(\d+)<\/v>/);
    if (v) { used.add(+v[1]); refs++; }
  }
  const keep = [...used].sort((a, b) => a - b);
  const remap = new Map(keep.map((old, i) => [old, i]));
  for (const p of sheetPaths) {
    write(p, read(p).replace(sRef, (m, a, inner) => `<c${a}>${inner.replace(/<v>(\d+)<\/v>/, (_, n) => `<v>${remap.get(+n)}</v>`)}</c>`));
  }
  const head = sst.slice(0, sst.search(/<si[\s>/]/) === -1 ? sst.indexOf('</sst>') : sst.search(/<si[\s>/]/))
    .replace(/\scount="\d+"/, ` count="${refs}"`).replace(/\suniqueCount="\d+"/, ` uniqueCount="${keep.length}"`);
  write('xl/sharedStrings.xml', head + keep.map(i => items[i]).join('') + '</sst>');
}
