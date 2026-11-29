// "Vehicle Condition" tab rules. Keys are Siebel field names on
// applet "ITGI Claims Vehicle Condition Form Applet" (BC "INS Claims Insured Property").

const LOW_CONFIDENCE = 0.8;

// "MP 13 CC-5137" → "MP13CC5137"
export const cleanReg = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// State-series (MP13CC5137, MP70C1894, DL3CAB1234) or Bharat series (22BH1234AA)
const REG_RE = /^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/;

// label: what the CRM shows. rule: 'fixed' | 'ai-place' | 'registration' | 'skip'
export const VEHICLE_FIELDS = [
  { field: 'Mileage', label: 'Mileage/Odometer Reading', rule: 'skip', note: 'Later' },
  { field: 'Vehicle Color', label: 'Vehicle Color', rule: 'skip', note: 'Later' },
  { field: 'Comments', label: 'Pre-Accident Condition', rule: 'fixed', value: 'Good' },
  { field: 'ITGI Injury Description', label: 'Particulars of Injuries', rule: 'fixed', value: 'Na' },
  { field: 'Location Address', label: 'Place of Accident/Pickup Location', rule: 'ai-place' },
  { field: 'Damage Description', label: 'Not Allowed Damages', rule: 'fixed', value: 'Na' },
  { field: 'Odometer Reading', label: 'ADR', rule: 'skip', note: 'Auto-filled by CRM — not touched' },
  { field: 'Damage Extent', label: 'Damage Extent', rule: 'fixed', value: 'Repairable' },
  { field: 'Damage Severity', label: 'Damage Severity', rule: 'fixed', value: 'Light' },
  // The prefilled value is often wrong → taken from the claim form and REPLACES what the CRM has.
  { field: 'Intimated Registration #', label: 'Registration #', rule: 'registration', overwrite: true },
  { field: 'Recovery Date', label: 'Registration Date', rule: 'skip', note: 'Prefilled' },
  { field: 'Loss Date', label: 'Loss Date', rule: 'skip', note: 'Prefilled' },
  { field: 'Loss Time', label: 'Loss Time', rule: 'skip', note: 'Prefilled' },
  { field: 'Insurer', label: 'Insurer', rule: 'skip', note: 'Later' },
  { field: 'Policy #', label: 'Policy #', rule: 'skip', note: 'Later' },
];

/**
 * @param {object} p
 * @param {object|null} p.claim         Gemini claim-form output
 * @param {string|null} p.registration  Registration # from the appraisal header (shown for comparison only)
 * @returns {{answers: Object<string,{label,value,source,warnings,skip,overwrite}>, checks: string[]}}
 */
export function buildVehicleCondition({ claim, registration }) {
  const answers = {};
  const checks = [];

  for (const f of VEHICLE_FIELDS) {
    const a = { label: f.label, value: '', source: '', warnings: [], skip: false, overwrite: !!f.overwrite };
    if (f.rule === 'skip') {
      a.skip = true;
      a.source = f.note;
    } else if (f.rule === 'fixed') {
      a.value = f.value;
      a.source = 'Fixed value';
    } else if (f.rule === 'registration') {
      a.source = 'Claim form → Details of Vehicle → Registration No.';
      const hdr = cleanReg(registration);
      if (!claim) {
        a.warnings.push('Claim form was not read');
      } else if (!('vehicle_registration' in claim)) {
        a.warnings.push('These documents were read by an older version — click "Re-read documents" to get the Registration No.');
      } else {
        a.value = cleanReg(claim.vehicle_registration);
        if (!a.value) a.warnings.push('Registration No. not found on the claim form');
        else if (!REG_RE.test(a.value)) a.warnings.push(`"${a.value}" does not look like a registration number — check the document`);
        const c = claim.confidence && claim.confidence.vehicle_registration;
        if (typeof c === 'number' && c < LOW_CONFIDENCE) a.warnings.push(`Low AI confidence (${Math.round(c * 100)}%) — check the document`);
      }
      if (hdr) a.source += hdr === a.value ? ' (same as the appraisal header)' : ` (appraisal header has ${hdr})`;
    } else if (f.rule === 'ai-place') {
      a.source = 'Claim form → Exact place where incident occurred';
      if (!claim) {
        a.warnings.push('Claim form was not read');
      } else {
        a.value = (claim.accident_place_english || '').trim();
        if (!a.value) a.warnings.push('Place not found on the claim form');
        const c = claim.confidence && claim.confidence.accident_place;
        if (typeof c === 'number' && c < LOW_CONFIDENCE) a.warnings.push(`Low AI confidence (${Math.round(c * 100)}%) — check the document`);
        if (claim.accident_place_original && claim.accident_place_original !== a.value) a.source += ` (written: "${claim.accident_place_original}")`;
      }
    }
    answers[f.field] = a;
  }
  if (!claim) checks.push('Claim form was not read — place of accident left blank.');
  return { answers, checks };
}
