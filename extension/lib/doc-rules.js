// Documents tab rules (applet "ITGI Claims Appraisal Document List Applet", status field "ITGI Attachment Status").
// 1. Waive Doc on WAIVE (only while it is still PENDING / empty — never pressed twice).
// 2. Select all → Change Records → Status = RECEIVED (Siebel leaves waived documents unchanged).
// 3. NOT_REQUIRED documents → Status = NOT REQUIRED.

export const DOC_RULES = {
  waive: 'CANCELLED CHEQUE',
  received: 'RECEIVED',
  notRequiredValue: 'NOT REQUIRED',
  notRequired: [
    'CERTIFIED COPY OF FIR',
    'FIRE BRIGADE REPORT, IF ANY',
    'REPORT OF METEOROLOGICAL DEPT',
    'ATTESTED / CERTIFIED PERMIT',
    'REPORT FROM SEISMOLOGY CENTRE',
  ],
  statusFieldLabel: 'Status', // as listed in the Change Records "Field" box
};

const norm = s => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
const isPendingLike = s => !norm(s) || norm(s) === 'PENDING';

/** docs: [{title, status}] → rows with what will happen and what the final status should be. */
export function planDocs(docs) {
  const nr = new Set(DOC_RULES.notRequired.map(norm));
  return docs.map(d => {
    const t = norm(d.title);
    if (t === norm(DOC_RULES.waive)) {
      return isPendingLike(d.status)
        ? { ...d, action: 'Waive Doc', expect: 'not PENDING' }
        : { ...d, action: `keep (already ${d.status})`, expect: 'not PENDING' };
    }
    if (nr.has(t)) return { ...d, action: norm(d.status) === DOC_RULES.notRequiredValue ? 'already NOT REQUIRED' : '→ NOT REQUIRED', expect: DOC_RULES.notRequiredValue };
    return { ...d, action: norm(d.status) === DOC_RULES.received ? 'already RECEIVED' : '→ RECEIVED', expect: DOC_RULES.received };
  });
}

/** true if a document's final status is what the rules want */
export function docOk(row) {
  if (row.expect === 'not PENDING') return !isPendingLike(row.status);
  return norm(row.status) === row.expect;
}
