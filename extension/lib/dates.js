// All dates are handled as UTC-midnight Date objects to avoid timezone drift.

const mk = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
};

// Dates coming from documents / the AI: day-first (DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY) or ISO (YYYY-MM-DD).
export function parseDayFirst(s) {
  if (!s) return null;
  const t = String(s).trim();
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return mk(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return mk(+m[3], +m[2], +m[1]);
  return null;
}

// Siebel business-component dates are canonical MM/DD/YYYY (optionally followed by a time).
export function parseSiebel(s) {
  if (!s) return null;
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? mk(+m[3], +m[1], +m[2]) : null;
}

export function fmt(d) {
  if (!d) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${p(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
}

// Completed years on `on`.
export function ageOn(dob, on) {
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday = on.getUTCMonth() < dob.getUTCMonth() ||
    (on.getUTCMonth() === dob.getUTCMonth() && on.getUTCDate() < dob.getUTCDate());
  return beforeBirthday ? age - 1 : age;
}
