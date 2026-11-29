// Appraisal header form ("ITGI Claims Appraisal Form Applet with GST") — shown above every tab.
import { parseSiebel, fmt } from './dates.js';

// type: 'text' | 'date' | 'time'. Dates are shown DD-MM-YYYY, times hh:mm AM/PM.
export const HEADER_FIELDS = [
  { field: 'Appraisal Type', label: 'Settlement Type', type: 'text', rule: 'fixed', value: 'Cashless' },
  { field: 'Reinspection Status', label: 'ReInspection Done', type: 'text', rule: 'fixed', value: 'Yes' },
  { field: 'Reinspection Date', label: 'ReInspection Date', type: 'date', rule: 'invoiceMinus1' },
  { field: 'ITGI Comments', label: 'Comments/ADR Remarks', type: 'text', rule: 'fixed', value: 'SURVEY DONE' },
  { field: 'Delivery Order date', label: 'Delivery Order Date', type: 'date', rule: 'invoiceMinus1' },
  { field: 'Delivery Order Time', label: 'Delivery Order Time', type: 'time', rule: 'fixed', value: '06:00 PM' },
];
export const HEADER_SOURCE_FIELDS = ['Invoice date'];

/** Siebel canonical value -> display value used in the panel */
export function toDisplay(type, raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (type === 'date') { const d = parseSiebel(v); return d ? fmt(d) : v; }
  if (type === 'time') {
    const m = v.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return v;
    const h = +m[1];
    return `${String(h % 12 || 12).padStart(2, '0')}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
  }
  return v;
}

/** @param {object} header  raw Siebel values keyed by field name (HEADER_FIELDS + HEADER_SOURCE_FIELDS) */
export function buildHeader(header) {
  const invoice = parseSiebel(header['Invoice date']);
  const dayBefore = invoice ? new Date(invoice.getTime() - 86400000) : null;
  const answers = {};
  const checks = [];
  if (!invoice) checks.push('Invoice Date is empty on the appraisal — ReInspection and Delivery Order dates cannot be calculated.');

  for (const f of HEADER_FIELDS) {
    const a = { label: f.label, type: f.type, value: '', source: '', warnings: [], skip: false, current: toDisplay(f.type, header[f.field]) };
    if (f.rule === 'fixed') {
      a.value = f.value;
      a.source = 'Fixed value';
    } else if (f.rule === 'invoiceMinus1') {
      a.value = fmt(dayBefore);
      a.source = invoice ? `Invoice Date ${fmt(invoice)} − 1 day` : 'Invoice Date − 1 day';
      if (!invoice) a.warnings.push('Invoice Date not set');
    }
    answers[f.field] = a;
  }
  return { answers, checks };
}
