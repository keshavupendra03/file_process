// Minimal Gemini REST client + the two extraction prompts.

const API = 'https://generativelanguage.googleapis.com/v1beta';

export async function listModels(apiKey) {
  const r = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } });
  if (!r.ok) throw new GeminiError(r.status, await r.text());
  const j = await r.json();
  return (j.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''));
}

// Newest stable "Flash" model available to this key (e.g. gemini-3.8-flash beats gemini-3.5-flash).
// Prefers plain stable names; falls back to any flash variant, then any gemini model.
export async function pickModel(apiKey) {
  const models = await listModels(apiKey);
  const ver = m => (m.match(/gemini-(\d+(?:\.\d+)?)/) || [, '0'])[1].split('.').map(Number);
  const newestFirst = (a, b) => { const x = ver(a), y = ver(b); return (y[0] - x[0]) || ((y[1] || 0) - (x[1] || 0)); };
  const tiers = [
    m => /^gemini-[\d.]+-flash$/.test(m),
    m => /^gemini-[\d.]+-flash(-\d+)?$/.test(m),
    m => /flash/.test(m) && !/lite|image|tts|audio|live|embedding/.test(m),
    m => /^gemini-/.test(m) && !/image|tts|audio|live|embedding/.test(m),
  ];
  for (const t of tiers) {
    const hit = models.filter(t).sort(newestFirst)[0];
    if (hit) return hit;
  }
  throw new Error('No usable Gemini model is available for this API key.');
}

export class GeminiError extends Error {
  constructor(status, body) { super(`Gemini ${status}: ${body.slice(0, 300)}`); this.status = status; }
}

const ATTEMPT_TIMEOUT_MS = 90000;
const RETRY_DELAYS = [3000, 8000];      // after a timeout / 429 / 500 / 503
let thinkingSupported = true;           // set false if the model rejects thinkingConfig

/**
 * @param {object} p
 * @param {(msg:string)=>void} [p.onLog]  progress lines (attempt timings, token usage)
 */
export async function generateJson({ apiKey, model, prompt, files, schema, onLog = () => {} }) {
  const makeBody = () => ({
    contents: [{
      role: 'user',
      parts: [{ text: prompt }, ...files.map(f => ({ inline_data: { mime_type: f.mime, data: f.data } }))],
    }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: schema,
      // Reading a document needs little reasoning; default "thinking" can take minutes.
      ...(thinkingSupported ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
    },
  });
  const url = `${API}/models/${encodeURIComponent(model)}:generateContent`;
  const kb = Math.round(files.reduce((s, f) => s + f.data.length * 0.75, 0) / 1024);

  for (let attempt = 0; ; attempt++) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ATTEMPT_TIMEOUT_MS);
    let r;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(makeBody()),
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      const why = e.name === 'AbortError' ? `no answer after ${ATTEMPT_TIMEOUT_MS / 1000} s` : e.message;
      if (attempt >= RETRY_DELAYS.length) throw new Error(`Gemini: ${why} (gave up after ${attempt + 1} attempts)`);
      onLog(`attempt ${attempt + 1}: ${why} — retrying`);
      await new Promise(res => setTimeout(res, RETRY_DELAYS[attempt]));
      continue;
    }
    clearTimeout(timer);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);

    if (r.ok) {
      const j = await r.json();
      const u = j.usageMetadata || {};
      onLog(`attempt ${attempt + 1}: ${secs} s · sent ${kb} KB · tokens in ${u.promptTokenCount ?? '?'}, thinking ${u.thoughtsTokenCount ?? 0}, out ${u.candidatesTokenCount ?? '?'}`);
      const text = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
      if (!text) throw new Error(`Gemini returned no content (${j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || 'unknown'})`);
      return JSON.parse(text);
    }

    const errText = await r.text();
    if (r.status === 400 && thinkingSupported && /thinking/i.test(errText)) {
      thinkingSupported = false; // this model doesn't accept thinkingLevel — resend without it
      onLog(`model does not accept a thinking setting — retrying without it`);
      attempt--;
      continue;
    }
    const retryable = [429, 500, 503].includes(r.status);
    onLog(`attempt ${attempt + 1}: HTTP ${r.status} after ${secs} s${retryable && attempt < RETRY_DELAYS.length ? ' — retrying' : ''}`);
    if (!retryable || attempt >= RETRY_DELAYS.length) throw new GeminiError(r.status, errText);
    await new Promise(res => setTimeout(res, RETRY_DELAYS[attempt]));
  }
}

const conf = keys => ({
  type: 'OBJECT',
  properties: Object.fromEntries(keys.map(k => [k, { type: 'NUMBER' }])),
});

export const CLAIM_FORM = {
  prompt: `These images are the pages of an Indian motor insurance claim form ("Duly Complete Claim Form"), filled in by hand. Handwriting may be in Hindi or English.

Extract:
1. accident_description_original: transcribe the WHOLE handwritten paragraph in the section describing how the accident occurred (e.g. "Please describe how the accident occurred" / दुर्घटना कैसे हुई) — it may run over several lines and may continue below the printed question. Keep the original language. Handwriting is often untidy: read it in context, give your best reading of every word, and put [?] right after any word you are not sure of. Return null ONLY if that section is blank — never because some words are hard to read.
2. accident_description_english: the same paragraph in simple, plain English — 1 to 2 short sentences, past tense, third person ("the vehicle..."). Translate Hindi faithfully; keep a [?] after any doubtful word (e.g. a place name). Do not add facts, names, places or times that are not written.
3. driver_gender: from the "Details of Driver" section — MALE or FEMALE. null if not marked or not legible.
4. driver_name: driver's name from "Details of Driver", as written. null if absent.
5. accident_place_original: from the "Details of incident (Accident / Theft)" section, the "Exact place where incident occurred", transcribed as written (Hindi or English).
6. accident_place_english: the same place written in English letters — transliterate place names (e.g. "गंगापुर जिला आगर" → "Gangapur, District Agar"); translate only common words like जिला (District), तहसील (Tehsil), गांव/ग्राम (Village), रोड (Road). Do not add anything that is not written.
7. vehicle_registration: from the "Details of Vehicle" section, the "Registration No." of the vehicle, letters and digits only, uppercase, no spaces or hyphens (e.g. "MP 13 CC 5137" → "MP13CC5137"). null if absent.
8. confidence: 0 to 1 for how sure you are about each item's legibility (lower it when you used [?]).

For the accident description, always give your best reading as described in 1–2. For the other items use null if you cannot read them. Never invent anything that is not written.`,
  schema: {
    type: 'OBJECT',
    properties: {
      accident_description_original: { type: 'STRING', nullable: true },
      accident_description_english: { type: 'STRING', nullable: true },
      driver_gender: { type: 'STRING', enum: ['MALE', 'FEMALE'], nullable: true },
      driver_name: { type: 'STRING', nullable: true },
      accident_place_original: { type: 'STRING', nullable: true },
      accident_place_english: { type: 'STRING', nullable: true },
      vehicle_registration: { type: 'STRING', nullable: true },
      confidence: conf(['accident_description', 'driver_gender', 'accident_place', 'vehicle_registration']),
    },
    required: ['accident_description_original', 'accident_description_english', 'driver_gender', 'driver_name',
      'accident_place_original', 'accident_place_english', 'vehicle_registration', 'confidence'],
  },
};

export const DRIVING_LICENCE = {
  prompt: `These images show an Indian driving licence: the card (front/back) and/or a verification printout or screenshot (e.g. Parivahan / Sarathi "DL details"). If a verification printout is present, prefer its values over the card.

Extract:
1. dl_number: the licence number exactly as printed, letters and digits only (no spaces or hyphens), e.g. MP4220090005029.
2. holder_name: full name of the licence holder.
3. dob: date of birth as DD-MM-YYYY.
4. validity_non_transport: the "Non-Transport" validity end date (valid till / NT), DD-MM-YYYY. null if absent.
5. validity_transport: the "Transport" validity end date, DD-MM-YYYY. null if absent.
6. issuing_authority_text: issuing authority / RTO name as printed, or null.
7. confidence: 0 to 1 per item for legibility.

Dates must be day-first. Use null for anything you cannot read. Never guess.`,
  schema: {
    type: 'OBJECT',
    properties: {
      dl_number: { type: 'STRING', nullable: true },
      holder_name: { type: 'STRING', nullable: true },
      dob: { type: 'STRING', nullable: true },
      validity_non_transport: { type: 'STRING', nullable: true },
      validity_transport: { type: 'STRING', nullable: true },
      issuing_authority_text: { type: 'STRING', nullable: true },
      confidence: conf(['dl_number', 'holder_name', 'dob', 'validity']),
    },
    required: ['dl_number', 'holder_name', 'dob', 'validity_non_transport', 'validity_transport', 'issuing_authority_text', 'confidence'],
  },
};
