// Questionnaire rules: question -> how its answer is produced.
// Edit FIXED to change constant answers. Question text must match the CRM (case/spacing ignored).

import { RTO, rtoCodeFromDl } from './rto.js';
import { parseDayFirst, fmt, ageOn } from './dates.js';

export const FIXED = {
  "DRIVER'S LICENSE CLASS": 'LMV',
  "DRIVER'S LICENSE TYPE": 'PERMANENT',
  'HAS THE FIR BEEN LODGED': 'NO',
  'IF YES, WAS THERE A DELAY': 'NO',
  'IF DELAYED THEN WHY?': 'NA',
  'IF YES, DATE OF FIR': 'NA',
  'IF YES, WHO LODGED THE FIR': 'NA',
  'FIR #': 'NA',
  'IF YES, WHICH POLICE STATION': 'NA',
  'IF YES, UNDER WHAT SECTION': 'NA',
  'SLA COMMENTS ON FIR': 'NA',
  'IS VEHICLE AT WORKSHOP': 'YES',
  'CLAIM INTIMATED BY OWNER / REPRESENTATIVE': 'REPRESENTATIVE',
  'REPORTED BY': 'WORKSHOP',
  'EXPECTED REPAIR TIME': '5 Days',
  'SUMMARY': 'NA',
  'ANY DAMAGE TO TP PROPERTY': 'NO',
  'WAS ANYONE HURT': 'NO',
  'IS THIRD PARTY DAMAGE': 'NO',
  'SLA COMMENTS ON TP LOSS': 'NA',
};

// Questions the CRM pre-fills with a wrong default (e.g. "Y"): our answer REPLACES what is there.
// Every other question keeps an existing answer.
export const OVERWRITE = ['WAS ANYONE HURT'];

// Left blank on purpose (filled manually for now).
export const SKIP = ["DRIVER'S RELATION TO INSURED", 'DRIVER TYPE - SELF / OTHER DRIVER / PARKED'];

export const norm = s => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();

const LOW_CONFIDENCE = 0.8;

/**
 * @param {object} p
 * @param {object|null} p.claim  Gemini output for the claim form
 * @param {object|null} p.dl     Gemini output for the driving licence
 * @param {Date|null}   p.lossDate
 * @param {object}      p.config { accidentPrefix, uppercase }
 * @returns {{answers: Object<string,{value:string,source:string,warnings:string[]}>, checks: string[]}}
 */
export function buildAnswers({ claim, dl, lossDate, config }) {
  const answers = {};
  const checks = [];
  const set = (q, value, source, warnings = []) => {
    let v = value == null ? '' : String(value).trim();
    if (config.uppercase) v = v.toUpperCase();
    answers[norm(q)] = { value: v, source, warnings };
  };
  const lowConf = (obj, key, label) =>
    obj && obj.confidence && typeof obj.confidence[key] === 'number' && obj.confidence[key] < LOW_CONFIDENCE
      ? [`Low AI confidence on ${label} (${Math.round(obj.confidence[key] * 100)}%) — check the document`] : [];

  for (const [q, v] of Object.entries(FIXED)) set(q, v, 'Fixed value');

  if (!lossDate) checks.push('Loss Date not found on the appraisal — age and DL validity could not be calculated.');

  // ---- Claim form ----
  if (!claim) {
    checks.push('Claim form was not read — accident description and gender left blank.');
  } else {
    const desc = (claim.accident_description_english || '').trim();
    const w = lowConf(claim, 'accident_description', 'accident description');
    if (!desc) w.push('Accident description not found on the claim form');
    const doubtful = (desc.match(/\[\?\]/g) || []).length;
    if (doubtful) {
      const written = claim.accident_description_original ? ` Written: "${claim.accident_description_original}"` : '';
      w.push(`${doubtful} word(s) marked [?] were hard to read — check them against the claim form and delete the [?] marks.${written}`);
    }
    const text = desc ? (config.accidentPrefix || '') + desc : '';
    set('SLA COMMENTS ON ACCIDENT', text, 'Claim form → how the accident occurred', w);
    set('CAUSE OF LOSS', text, 'Same as SLA COMMENTS ON ACCIDENT', w);

    const g = claim.driver_gender ? String(claim.driver_gender).toUpperCase() : '';
    const gw = lowConf(claim, 'driver_gender', 'gender');
    if (!g) gw.push('Gender not found in Details of Driver');
    set("DRIVER'S GENDER", g, 'Claim form → Details of Driver', gw);
  }

  // ---- Driving licence ----
  if (!dl) {
    checks.push('Driving licence was not read — DL questions left blank.');
  } else {
    const dlNo = (dl.dl_number || '').toUpperCase().replace(/\s+/g, '');
    set('DRIVING LICENSE NO.', dlNo, 'Driving licence', lowConf(dl, 'dl_number', 'DL number'));
    set("DRIVER'S NAME", dl.holder_name, 'Driving licence', lowConf(dl, 'holder_name', 'name'));

    // DOB + age
    const dob = parseDayFirst(dl.dob);
    const dobW = lowConf(dl, 'dob', 'date of birth');
    if (dl.dob && !dob) dobW.push(`Could not read DOB "${dl.dob}"`);
    set("DRIVER'S DATE OF BIRTH", fmt(dob), 'Driving licence', dobW);
    if (dob && lossDate) {
      const age = ageOn(dob, lossDate);
      const aw = [...dobW];
      if (age < 18 || age > 90) aw.push(`Age ${age} looks wrong — DOB may be misread`);
      set("DRIVER'S AGE", String(age), `DOB ${fmt(dob)} → loss date ${fmt(lossDate)}`, aw);
    } else {
      set("DRIVER'S AGE", '', 'Needs DOB and loss date', ['Age not calculated']);
    }

    // Licensing authority from RTO code
    const code = rtoCodeFromDl(dlNo);
    const rto = code && RTO[code];
    set('LICENSING AUTHORITY', rto || '', code ? `RTO code ${code}` : 'DL number',
      rto ? [] : [`RTO code ${code || '?'} not in lookup table${dl.issuing_authority_text ? ` (DL says: ${dl.issuing_authority_text})` : ''}`]);

    // Validity — non-transport for LMV; fall back to transport with a warning
    let validity = parseDayFirst(dl.validity_non_transport);
    const vw = lowConf(dl, 'validity', 'validity date');
    let vsrc = 'Driving licence → non-transport validity';
    if (!validity && dl.validity_transport) {
      validity = parseDayFirst(dl.validity_transport);
      vsrc = 'Driving licence → transport validity (no non-transport date found)';
      vw.push('Used transport validity — no non-transport date on the DL');
    }
    if (!validity) vw.push('Validity date not found');
    set('DRIVING LICENSE VALID UP TO', fmt(validity), vsrc, vw);

    if (validity && lossDate) {
      const ok = validity.getTime() >= lossDate.getTime();
      set('SLA COMMENTS ON VALIDITY OF DL', ok ? 'VALID' : 'INVALID',
        `Valid up to ${fmt(validity)} vs loss date ${fmt(lossDate)}`,
        ok ? [] : [`DL EXPIRED on ${fmt(validity)}, before the accident (${fmt(lossDate)}) — review before filling`]);
    } else {
      set('SLA COMMENTS ON VALIDITY OF DL', '', 'Needs validity and loss date', ['Validity not determined']);
    }

    // Cross-check: claim-form driver name vs DL name
    if (claim && claim.driver_name && dl.holder_name && !namesLookAlike(claim.driver_name, dl.holder_name)) {
      checks.push(`Driver name on claim form ("${claim.driver_name}") does not match DL ("${dl.holder_name}").`);
    }
  }

  for (const q of SKIP) answers[norm(q)] = { value: '', source: 'Left blank (manual)', warnings: [], skip: true };
  for (const q of OVERWRITE) {
    const a = answers[norm(q)];
    if (a) { a.overwrite = true; a.source += ' (replaces the CRM default)'; }
  }
  return { answers, checks };
}

function namesLookAlike(a, b) {
  const toks = s => norm(s).replace(/[^A-Z ]/g, '').split(' ').filter(t => t.length > 1);
  const A = toks(a), B = new Set(toks(b));
  return A.some(t => B.has(t));
}
