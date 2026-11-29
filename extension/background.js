import { getConfig, SECTIONS } from './lib/config.js';
import { generateJson, pickModel, CLAIM_FORM, DRIVING_LICENCE } from './lib/gemini.js';
import { buildAnswers } from './lib/rules.js';
import { buildVehicleCondition } from './lib/vehicle-condition.js';
import { parseSiebel, fmt } from './lib/dates.js';
import { buildExcelRows, rowsToEdits, CLAIM_DETAIL_FIELDS, INSURED_VEHICLE_FIELDS, VEHICLE_CONDITION_FIELDS, HEADER_AMOUNT_FIELDS } from './lib/excel-map.js';
import { fillTemplate } from './lib/xlsx-template.js';
import { HEADER_FIELDS, HEADER_SOURCE_FIELDS, buildHeader } from './lib/header-rules.js';
import { MANUAL_PROMPT, parseManualReply } from './lib/manual-ai.js';
import { DOC_RULES, planDocs, docOk } from './lib/doc-rules.js';

const DOC_TIMEOUT_MS = 60000;
const CACHE_KEY = 'extractions'; // chrome.storage.session: { [jobId]: { claim, dl, at } }

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// One run at a time: { ctx, port, timer }
let pending = null;

const send = (port, msg) => { try { port.postMessage(msg); } catch (_) { /* panel closed */ } };
const progress = (port, text) => send(port, { type: 'progress', text });

function clearPending() {
  if (pending) clearTimeout(pending.timer);
  pending = null;
}

async function getCached(jobId) {
  const all = (await chrome.storage.session.get(CACHE_KEY))[CACHE_KEY] || {};
  return jobId ? all[jobId] : null;
}
async function setCached(jobId, data) {
  if (!jobId) return;
  const all = (await chrome.storage.session.get(CACHE_KEY))[CACHE_KEY] || {};
  all[jobId] = { ...data, at: Date.now() };
  await chrome.storage.session.set({ [CACHE_KEY]: all });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'autofill') return;

  port.onMessage.addListener(async msg => {
    if (msg.type === 'ping') return; // keep-alive
    if (msg.type !== 'start') return;
    const ctx = msg.ctx;

    if (!msg.force) {
      const cached = await getCached(ctx.jobId);
      if (cached) {
        progress(port, `Using documents already read for job ${ctx.jobId} at ${new Date(cached.at).toLocaleTimeString()} (click "Re-read documents" to read again).`);
        send(port, await buildResult(ctx, cached.claim, cached.dl, true));
        return;
      }
    }

    const cfg = await getConfig();
    if (cfg.provider === 'gemini' && !cfg.apiKey) {
      send(port, { type: 'error', message: 'Gemini API key is not set. Click the extension icon to open settings and add it (or choose "ChatGPT (manual)").' });
      return;
    }
    clearPending();
    pending = {
      ctx,
      port,
      timer: setTimeout(() => {
        if (pending && pending.port === port) {
          send(port, { type: 'error', message: 'The document viewer did not report back within 60 seconds. Possible causes: Chrome blocked the pop-up (look for the blocked-pop-up icon in the address bar), the viewer is unavailable (before 7 AM), or it is very slow. Use "Copy log" and share it.' });
          clearPending();
        }
      }, DOC_TIMEOUT_MS),
    };
    send(port, { type: 'ready' });
  });

  port.onDisconnect.addListener(() => {
    if (pending && pending.port === port) clearPending();
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'docsDiag') {
    if (pending) progress(pending.port, `  viewer: ${msg.text}`);
    return;
  }

  if (msg.type === 'docsPage') {
    if (!pending) {
      sendResponse({ want: [] });
      return;
    }
    // The viewer title shows "Claim Number / Job Number"; for some claims both are the claim number.
    // Accept it if either matches this appraisal's job number or claim number.
    const mine = [pending.ctx.jobId, pending.ctx.claimId].filter(Boolean);
    const shown = [msg.jobId, msg.claimId].filter(Boolean);
    const sameJob = !shown.length || shown.some(x => mine.includes(x));
    if (sameJob) {
      const summary = msg.sections.map(s => `${s.name} (${s.count})`).join(', ');
      progress(pending.port, `Document viewer opened — ${summary}`);
    } else {
      progress(pending.port, `⚠ The viewer shows claim ${msg.claimId || '?'} / job ${msg.jobId || '?'}, but this run is for job ${pending.ctx.jobId} (claim ${pending.ctx.claimId || '?'}) — ignored (wrong claim).`);
    }
    sendResponse({ want: sameJob ? [SECTIONS.claimForm, SECTIONS.dl] : [] });
    return;
  }

  if (msg.type === 'docsFiles') {
    if (!pending) return;
    progress(pending.port, `Received ${msg.files.length} file(s) from the viewer.`);
    const run = pending;
    clearTimeout(run.timer);
    pending = null;
    // Close the viewer window we caused to open.
    if (sender.tab && sender.tab.id != null) chrome.tabs.remove(sender.tab.id).catch(() => {});
    getConfig().then(cfg => (cfg.provider === 'chatgpt-manual' ? manualHandoff : extract)(run, msg.files, msg.errors || []))
      .catch(e => send(run.port, { type: 'error', message: e.message }));
  }
});

// ---------- ChatGPT (manual) provider ----------
const MANUAL_FOLDER = 'ITGI-current';
const MANUAL_IDS = 'manualDownloadIds';

// Delete the files this extension saved for the previous claim (customer documents shouldn't pile up).
async function clearManualFiles() {
  const ids = (await chrome.storage.local.get(MANUAL_IDS))[MANUAL_IDS] || [];
  for (const id of ids) {
    try { await chrome.downloads.removeFile(id); } catch (_) { /* already gone */ }
    try { await chrome.downloads.erase({ id }); } catch (_) {}
  }
  await chrome.storage.local.set({ [MANUAL_IDS]: [] });
}

async function manualHandoff(run, files, fetchErrors) {
  const { port } = run;
  for (const e of fetchErrors) progress(port, `⚠ ${e}`);
  const wanted = files.filter(f => f.section === SECTIONS.claimForm || f.section === SECTIONS.dl);
  if (!wanted.length) throw new Error('No claim form or driving licence documents found on this claim.');
  await clearManualFiles();
  const ids = [];
  const names = [];
  const counter = {};
  for (const f of wanted) {
    const kind = f.section === SECTIONS.claimForm ? 'claim-form' : 'driving-licence';
    counter[kind] = (counter[kind] || 0) + 1;
    const ext = f.mime === 'application/pdf' ? 'pdf' : f.mime === 'image/png' ? 'png' : 'jpg';
    const name = `${kind}-${counter[kind]}.${ext}`;
    const id = await chrome.downloads.download({
      url: `data:${f.mime};base64,${f.data}`,
      filename: `${MANUAL_FOLDER}/${name}`,
      conflictAction: 'overwrite',
      saveAs: false,
    });
    ids.push(id);
    names.push(name);
  }
  await chrome.storage.local.set({ [MANUAL_IDS]: ids });
  progress(port, `Saved ${names.length} file(s) to Downloads\\${MANUAL_FOLDER}: ${names.join(', ')}`);
  send(port, { type: 'manual', prompt: MANUAL_PROMPT, folder: `Downloads\\${MANUAL_FOLDER}`, files: names });
}

// ---------- Questionnaire cache + Excel checklist ----------
const QA_KEY = 'questionnaires'; // chrome.storage.session: { [jobId]: { answers: {Q: answer}, at } }

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handlers = {
    async docPlan() {
      const cfg = await getConfig();
      return { ok: true, rules: DOC_RULES, rows: planDocs(msg.docs), allowWrite: cfg.allowWrite };
    },
    async docCheck() {
      // msg.before: planned rows; msg.after: [{title,status}] read back from the CRM
      const plan = new Map(msg.before.map(r => [r.title, r]));
      const locked = new Set(msg.locked || []);
      return { ok: true, rows: msg.after.map(d => {
        const p = plan.get(d.title) || planDocs([d])[0];
        const row = { ...p, status: d.status };
        if (locked.has(d.title)) return { ...row, action: 'locked by CRM — left as is', ok: true };
        return { ...row, ok: docOk(row) };
      }) };
    },
    async settings() {
      const cfg = await getConfig();
      return { ok: true, allowWrite: cfg.allowWrite, provider: cfg.provider };
    },
    // Pasted ChatGPT reply -> same result as the Gemini path (and cached per job).
    async manualParse() {
      const { claim, dl } = parseManualReply(msg.text);
      await setCached(msg.ctx.jobId, { claim, dl });
      await clearManualFiles();
      return { ok: true, result: await buildResult(msg.ctx, claim, dl, false) };
    },
    async manualPrompt() {
      return { ok: true, prompt: MANUAL_PROMPT };
    },
    async headerFields() {
      return { ok: true, fields: [...HEADER_FIELDS.map(f => f.field), ...HEADER_SOURCE_FIELDS] };
    },
    async headerPreview() {
      const cfg = await getConfig();
      return { ok: true, ...buildHeader(msg.header), allowWrite: cfg.allowWrite };
    },
    async excelFields() {
      return { ok: true, fields: CLAIM_DETAIL_FIELDS, vehicleFields: INSURED_VEHICLE_FIELDS, conditionFields: VEHICLE_CONDITION_FIELDS,
        headerFields: Object.values(HEADER_AMOUNT_FIELDS) };
    },
    async cacheQuestionnaire() {
      if (!msg.jobId) return { ok: true };
      const all = (await chrome.storage.session.get(QA_KEY))[QA_KEY] || {};
      all[msg.jobId] = { answers: Object.fromEntries(msg.rows.map(r => [r.question, r.answer])), at: Date.now() };
      await chrome.storage.session.set({ [QA_KEY]: all });
      return { ok: true };
    },
    async excelPreview() {
      const { excelTemplate, excelTemplateName } = await chrome.storage.local.get(['excelTemplate', 'excelTemplateName']);
      const qaAll = (await chrome.storage.session.get(QA_KEY))[QA_KEY] || {};
      const cached = await getCached(msg.jobId);
      let aiAnswers = null;
      if (cached) {
        const cfg = await getConfig();
        aiAnswers = buildAnswers({ claim: cached.claim, dl: cached.dl, lossDate: parseSiebel(msg.claim.lossDate), config: cfg }).answers;
      }
      const questionnaire = msg.questionnaire || (qaAll[msg.jobId] ? qaAll[msg.jobId].answers : null);
      const aiPlace = cached && cached.claim ? cached.claim.accident_place_english : null;
      const rows = buildExcelRows({ claim: msg.claim, questionnaire, aiAnswers, vehicle: msg.vehicle || null, aiPlace, header: msg.header || null });
      return { ok: true, rows, templateName: excelTemplate ? excelTemplateName : null };
    },
    async excelBuild() {
      const { excelTemplate } = await chrome.storage.local.get('excelTemplate');
      if (!excelTemplate) throw new Error('No Excel template uploaded. Open the extension settings and upload it.');
      const bytes = await fillTemplate(b64ToBytes(excelTemplate), rowsToEdits(msg.rows));
      return { ok: true, data: bytesToB64(bytes) };
    },
  };
  const fn = handlers[msg.type];
  if (!fn) return false;
  fn().then(sendResponse, e => sendResponse({ ok: false, error: e.message || String(e) }));
  return true; // async response
});

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function extract(run, files, fetchErrors) {
  const { port, ctx } = run;
  const cfg = await getConfig();
  for (const e of fetchErrors) progress(port, `⚠ ${e}`);

  const bySection = name => files.filter(f => f.section === name);
  const claimFiles = bySection(SECTIONS.claimForm);
  const dlFiles = bySection(SECTIONS.dl);

  let model;
  try { model = await resolveModel(cfg, false); } catch (e) { throw new Error(`Could not choose a Gemini model: ${e.message}`); }
  progress(port, `Downloaded ${claimFiles.length} claim-form file(s), ${dlFiles.length} driving-licence file(s). Asking Gemini (${model})…`);

  const call = async (label, def, fs) => {
    if (!fs.length) { progress(port, `⚠ No "${label}" documents uploaded on this claim.`); return null; }
    const t0 = Date.now();
    const run = m => generateJson({ apiKey: cfg.apiKey, model: m, prompt: def.prompt, files: fs, schema: def.schema,
      onLog: t => progress(port, `  ${label}: ${t}`) });
    try {
      let out;
      try {
        out = await run(model);
      } catch (e) {
        if (e.status !== 404) throw e;
        // Model retired / not available: pick the newest available one and retry once.
        const fresh = await resolveModel(cfg, true);
        progress(port, `Model ${model} is not available — switching to ${fresh}.`);
        out = await run(fresh);
      }
      progress(port, `✓ ${label} read in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return out;
    } catch (e) {
      progress(port, `✗ ${label}: ${e.message}`);
      return null;
    }
  };

  const [claim, dl] = await Promise.all([
    call('Claim form', CLAIM_FORM, claimFiles),
    call('Driving licence', DRIVING_LICENCE, dlFiles),
  ]);
  if (claim || dl) await setCached(ctx.jobId, { claim, dl });
  send(port, await buildResult(ctx, claim, dl, false));
}

// Model to use: the one chosen in settings, else the automatically picked one (re-checked daily).
// force=true re-picks (used after a 404) and clears a retired manual choice.
const modelPicks = {}; // in-flight picks shared by the two parallel Gemini calls, keyed by force
async function resolveModel(cfg, force) {
  if (!force && cfg.model) return cfg.model;
  const { autoModel, autoModelAt } = await chrome.storage.local.get(['autoModel', 'autoModelAt']);
  if (!force && autoModel && Date.now() - (autoModelAt || 0) < 86400000) return autoModel;
  const key = force ? 'force' : 'normal';
  modelPicks[key] ||= pickModel(cfg.apiKey).then(async m => {
    await chrome.storage.local.set({ autoModel: m, autoModelAt: Date.now(), ...(force ? { model: '' } : {}) });
    return m;
  }).finally(() => { setTimeout(() => { delete modelPicks[key]; }, 5000); });
  return modelPicks[key];
}

async function buildResult(ctx, claim, dl, cached) {
  const cfg = await getConfig();
  const lossDate = parseSiebel(ctx.lossDate);
  return {
    type: 'result',
    cached,
    lossDate: fmt(lossDate),
    questionnaire: buildAnswers({ claim, dl, lossDate, config: cfg }),
    vehicle: buildVehicleCondition({ claim, registration: ctx.registration }),
    extracted: { claim, dl },
    allowWrite: cfg.allowWrite,
  };
}
