// Excel checklist: which template cell gets which CRM value.
// Edit EXCEL_CELLS to add/move cells. Only write the top-left cell of a merged range.

import { parseSiebel, parseDayFirst, fmt } from './dates.js';
import { norm } from './rules.js';
import { excelDate, excelTime } from './xlsx-template.js';

// Claim Detail tab — applet "ITGI INS Claims Form Applet", BC "INS Claims"
export const CLAIM_DETAIL_FIELDS = {
  lossDate: 'Loss Date',
  insuredName: 'ITGI - Claims Contact Name',
  policyNo: 'Policy Number',
  make: 'ITGI Make',
  p400Claim: 'ITGI P400 Claim Number',
  registration: 'ITGI Intimated Registration #',
  reportedDate: 'Reported Date',
  lossTime: 'Loss Time',
  inceptionDate: 'Policy Effectve Date', // (sic) Siebel field name
  facility: 'ITGI Facility',
};

// Insured Vehicle Detail tab — applet "ITGI INS Claims Insured Vehicle Form Applet", BC "INS Vehicle".
// (Claim Detail also has a Chassis # but it can hold a placeholder like 123456.)
export const INSURED_VEHICLE_FIELDS = {
  chassis: 'ITGI Chassis Number',
};

// Appraisal header (form above every tab) — amounts for Sheet 2.
export const HEADER_AMOUNT_FIELDS = {
  billPassed: 'ITGI Claim Bill Before GST MVF Total',          // "Claim Bill Passed"
  taxableService: 'ITGI Labor Charges MVF Total',             // "Taxable Service"
  taxService: 'Proportionate Labor GST Amount MVF Total',     // "Total Tax On Services"
  taxableGoods: 'ITGI Part Cost MVF Total',                   // "Taxable Goods"
  taxGoods: 'Proportionate Part GST Amount MVF Total',        // "Total Tax On Goods"
};

const num = s => {
  const t = String(s == null ? '' : s).replace(/[^0-9.\-]/g, '');
  return t === '' || isNaN(+t) ? null : +t;
};
const money = n => (Math.round(n * 100) / 100).toFixed(2);

// Sum of header amounts (keys of HEADER_AMOUNT_FIELDS) → {value, source, warnings}
function headerSum(d, keys, labels) {
  const h = d.header || {};
  const vals = keys.map(k => num(h[HEADER_AMOUNT_FIELDS[k]]));
  const source = `Header → ${labels.join(' + ')}`;
  const missing = labels.filter((_, i) => vals[i] === null);
  if (missing.length) return { value: '', source, warnings: [`${missing.join(', ')} not found on the header`] };
  return { value: money(vals.reduce((a, b) => a + b, 0)), source: `${source} (${vals.map(money).join(' + ')})` };
}

// Vehicle Condition tab — applet "ITGI Claims Vehicle Condition Form Applet".
export const VEHICLE_CONDITION_FIELDS = ['Location Address']; // "Place of Accident/Pickup Location"

// Contract Period (D8) = Policy Inception Date … + CONTRACT_YEARS − 1 day, written "DD/MM/YYYY - DD/MM/YYYY".
// (User's example: 28/03/2026 → "28/03/2026 - 27/03/2028". Set to 1 for one-year policies.)
export const CONTRACT_YEARS = 2;

const slash = dt => fmt(dt).replace(/-/g, '/');

function contractPeriod(d) {
  const raw = (d.claim.inceptionDate || '').trim();
  const source = `Claim Detail → Policy Inception Date + ${CONTRACT_YEARS} year(s) − 1 day`;
  const start = parseSiebel(raw);
  if (!start) return { value: '', source, warnings: [raw ? `Could not read Policy Inception Date "${raw}"` : 'Policy Inception Date is empty in the CRM'] };
  const end = new Date(Date.UTC(start.getUTCFullYear() + CONTRACT_YEARS, start.getUTCMonth(), start.getUTCDate()) - 86400000);
  return { value: `${slash(start)} - ${slash(end)}`, source };
}

function locationOfLoss(d) {
  const crm = ((d.vehicle && d.vehicle['Location Address']) || '').trim();
  if (crm) return { value: crm.toUpperCase(), source: 'Vehicle Condition → Place of Accident/Pickup Location' };
  if (d.aiPlace) {
    return { value: String(d.aiPlace).toUpperCase(), source: 'AI: claim form → exact place of incident',
      warnings: ['Vehicle Condition has no Place of Accident yet — using the AI value from the claim form'] };
  }
  return { value: '', source: 'Vehicle Condition → Place of Accident/Pickup Location', warnings: ['Place of Accident is empty on Vehicle Condition'] };
}

// type: 'text' | 'date' | 'time'.  get(d) returns {value, source, warnings?}
export const EXCEL_CELLS = [
  { sheet: 'Sheet 1', ref: 'B6', label: 'Date of Loss', type: 'date', get: d => cd(d, 'lossDate', 'date') },
  { sheet: 'Sheet 1', ref: 'D6', label: 'Claim No', type: 'text', get: d => cd(d, 'p400Claim') },
  { sheet: 'Sheet 1', ref: 'B7', label: 'Insured Name', type: 'text', get: d => cd(d, 'insuredName') },
  { sheet: 'Sheet 1', ref: 'D7', label: 'Vehicle No', type: 'text', get: d => cd(d, 'registration') },
  { sheet: 'Sheet 1', ref: 'B8', label: 'Policy No', type: 'text', get: d => cd(d, 'policyNo') },
  { sheet: 'Sheet 1', ref: 'D8', label: 'Contract Period', type: 'text', get: contractPeriod },
  { sheet: 'Sheet 1', ref: 'B10', label: 'Make', type: 'text', get: d => cd(d, 'make') },
  { sheet: 'Sheet 1', ref: 'D10', label: 'Date of Intimation', type: 'date', get: d => cd(d, 'reportedDate', 'date') },
  { sheet: 'Sheet 1', ref: 'B13', label: 'Time of Loss', type: 'time', get: d => cd(d, 'lossTime', 'time') },
  { sheet: 'Sheet 1', ref: 'B14', label: 'Location of Loss', type: 'text', get: locationOfLoss },
  { sheet: 'Sheet 1', ref: 'B15', label: 'Driver Name', type: 'text', get: d => qa(d, "DRIVER'S NAME") },
  { sheet: 'Sheet 1', ref: 'B18', label: 'Description of Loss', type: 'text', get: d => qa(d, 'SLA COMMENTS ON ACCIDENT') },
  { sheet: 'Sheet 1', ref: 'B25', label: 'Date of Receive Premium', type: 'date', get: d => cd(d, 'inceptionDate', 'date') },
  { sheet: 'Sheet 1', ref: 'B26', label: 'Actual Vehicle No this Claim', type: 'text', get: d => cd(d, 'registration') },
  { sheet: 'Sheet 1', ref: 'B27', label: 'How was Actual Vehicle confirmed?', type: 'text', get: d => {
      const c = cd(d, 'chassis');
      return { ...c, value: c.value ? ` VERIFY BY CHASSIS NO. ${c.value}` : '' };
    } },
  { sheet: 'Sheet 1', ref: 'B30', label: 'Driver License Validity Period', type: 'date', get: d => qa(d, 'DRIVING LICENSE VALID UP TO', 'date') },
  { sheet: 'Sheet 2', ref: 'E5', label: 'Garage Name', type: 'text', get: d => cd(d, 'facility') },
  { sheet: 'Sheet 2', ref: 'J18', label: 'Parts Amount (Fixed) = Taxable Goods + Tax On Goods', type: 'number',
    get: d => headerSum(d, ['taxableGoods', 'taxGoods'], ['Taxable Goods', 'Total Tax On Goods']) },
  { sheet: 'Sheet 2', ref: 'J19', label: 'Labour Amount (Fixed) = Taxable Service + Tax On Services', type: 'number',
    get: d => headerSum(d, ['taxableService', 'taxService'], ['Taxable Service', 'Total Tax On Services']) },
  { sheet: 'Sheet 2', ref: 'J22', label: 'Liability on Repair Basis (Fixed) = Claim Bill Passed', type: 'number',
    get: d => headerSum(d, ['billPassed'], ['Claim Bill Passed']) },
];

const LABELS = { lossDate: 'Loss Date', insuredName: 'Insured Name', policyNo: 'P400 Policy #', make: 'Make',
  p400Claim: 'P400 Claim #', registration: 'Registration #', reportedDate: 'Reported Date', lossTime: 'Loss Time',
  inceptionDate: 'Policy Inception Date', facility: 'Facility', chassis: 'Chassis #' };

// CRM value -> display string (dates DD-MM-YYYY, time HH:MM:SS)
function cd(d, key, kind) {
  const raw = (d.claim[key] || '').trim();
  const source = `${key in INSURED_VEHICLE_FIELDS ? 'Insured Vehicle Detail' : 'Claim Detail'} → ${LABELS[key]}`;
  if (!raw) return { value: '', source, warnings: [`${LABELS[key]} is empty in the CRM`] };
  if (kind === 'date') {
    const dt = parseSiebel(raw);
    return dt ? { value: fmt(dt), source } : { value: raw, source, warnings: [`Could not read date "${raw}"`] };
  }
  if (kind === 'time') {
    const m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    return m ? { value: `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}`, source } : { value: raw, source, warnings: [`Could not read time "${raw}"`] };
  }
  return { value: raw, source };
}

// Questionnaire value: the CRM answer if the Questionnaire tab was read this session, else the AI's proposal.
function qa(d, question, kind) {
  const q = norm(question);
  const crm = d.questionnaire && d.questionnaire[q];
  if (crm && crm.trim()) {
    const v = kind === 'date' ? normaliseDayFirst(crm) : crm.trim();
    return { value: v, source: `Questionnaire → ${question}` };
  }
  const ai = d.aiAnswers && d.aiAnswers[q];
  if (ai && ai.value) {
    return { value: kind === 'date' ? normaliseDayFirst(ai.value) : ai.value, source: `AI proposal for ${question}`,
      warnings: ['Questionnaire not read yet — using the AI value. Open the Questionnaire tab and click Read documents to use the CRM answer.'] };
  }
  return { value: '', source: `Questionnaire → ${question}`,
    warnings: ['Not available — open the Questionnaire tab and click Read documents first'] };
}

function normaliseDayFirst(s) {
  const dt = parseDayFirst(s);
  return dt ? fmt(dt) : s.trim();
}

/** Reviewed panel rows -> fillTemplate edits. Dates/times become real Excel dates so the template's formats apply. */
export function rowsToEdits(rows) {
  const edits = {};
  for (const r of rows) (edits[r.sheet] ||= {})[r.ref] = toCell(r);
  return edits;
}

function toCell(r) {
  const v = String(r.value || '').trim();
  if (!v) return { type: 'empty' };
  if (r.type === 'date') {
    const d = parseDayFirst(v);
    return d ? { type: 'number', value: excelDate(d) } : { type: 'string', value: v };
  }
  if (r.type === 'time') {
    const m = v.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    return m ? { type: 'number', value: excelTime(+m[1], +m[2], +(m[3] || 0)) } : { type: 'string', value: v };
  }
  if (r.type === 'number') {
    const n = num(v);
    return n === null ? { type: 'string', value: v } : { type: 'number', value: Math.round(n * 100) / 100 };
  }
  return { type: 'string', value: v };
}

/** Rows for the review panel. data = { claim: {key: raw}, questionnaire: {Q: answer}|null, aiAnswers|null,
 *  vehicle: {fieldName: raw}|null (Vehicle Condition), aiPlace: string|null (claim-form place from the AI),
 *  header: {fieldName: raw}|null (appraisal header amounts) } */
export function buildExcelRows(data) {
  return EXCEL_CELLS.map(c => {
    const r = c.get(data);
    return { sheet: c.sheet, ref: c.ref, label: c.label, type: c.type, value: r.value || '', source: r.source, warnings: r.warnings || [] };
  });
}
