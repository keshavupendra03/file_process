// "ChatGPT (manual)" provider: the user uploads the saved images to chatgpt.com themselves,
// pastes this prompt, and pastes the reply back into the panel. Same fields as the Gemini path.

import { CLAIM_FORM, DRIVING_LICENCE } from './gemini.js';

// Example JSON built from the Gemini response schemas, so both providers return identical shapes.
function skeleton(schema) {
  if (schema.type === 'OBJECT') {
    return Object.fromEntries(Object.entries(schema.properties).map(([k, s]) => [k, skeleton(s)]));
  }
  if (schema.enum) return schema.enum.join(' | ') + (schema.nullable ? ' | null' : '');
  if (schema.type === 'NUMBER') return 0.0;
  return schema.nullable ? 'string | null' : 'string';
}

const stripIntro = p => p.replace(/^These images (are|show)[^\n]*\n+/, '');

export const MANUAL_PROMPT = `I have attached images from an Indian motor insurance claim. Some images are pages of a handwritten "Duly Complete Claim Form" (may be in Hindi). The others are a driving licence card and/or a driving-licence verification printout. Work out which image is which.

PART 1 — CLAIM FORM (handwritten, Hindi or English)
${stripIntro(CLAIM_FORM.prompt)}

PART 2 — DRIVING LICENCE (if a verification printout is present, prefer its values over the card)
${stripIntro(DRIVING_LICENCE.prompt)}

Reply with ONLY one JSON object exactly in this shape — no explanation, no markdown, no code block:
${JSON.stringify({ claim_form: skeleton(CLAIM_FORM.schema), driving_licence: skeleton(DRIVING_LICENCE.schema) }, null, 2)}

Give your best reading of the accident description (doubtful words marked [?]); for other items use null if you cannot read them. Never invent anything that is not written. Dates must be DD-MM-YYYY. Confidence values are numbers from 0 to 1.`;

const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj && obj[k] !== undefined ? obj[k] : null]));

/** Parse the pasted ChatGPT reply. Accepts code fences / extra text around the JSON. */
export function parseManualReply(text) {
  const t = String(text || '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON found in the pasted reply. Copy the whole ChatGPT answer (use its copy button).');
  let obj;
  try { obj = JSON.parse(t.slice(start, end + 1)); } catch (e) {
    throw new Error(`The reply is not valid JSON (${e.message}). Ask ChatGPT: "Reply with only the JSON", then copy it again.`);
  }
  const claimRaw = obj.claim_form || obj.claimForm || obj.claim || null;
  const dlRaw = obj.driving_licence || obj.driving_license || obj.drivingLicence || obj.dl || null;
  if (!claimRaw && !dlRaw) throw new Error('The JSON has neither "claim_form" nor "driving_licence".');
  const clean = (raw, schema) => {
    if (!raw || typeof raw !== 'object') return null;
    const o = pick(raw, Object.keys(schema.properties));
    for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && /^(null|n\/a|)$/i.test(v.trim())) o[k] = null;
    if ('driver_gender' in o && o.driver_gender != null) {
      const g = String(o.driver_gender).toUpperCase().trim();
      o.driver_gender = g === 'MALE' || g === 'FEMALE' ? g : null;
    }
    if (!o.confidence || typeof o.confidence !== 'object') o.confidence = {};
    return o;
  };
  return { claim: clean(claimRaw, CLAIM_FORM.schema), dl: clean(dlRaw, DRIVING_LICENCE.schema) };
}
