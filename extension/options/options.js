import { DEFAULTS, getConfig } from '../lib/config.js';
import { listModels, pickModel } from '../lib/gemini.js';

const $ = id => document.getElementById(id);
const status = (t, color = '#0b7a3e') => { $('status').textContent = t; $('status').style.color = color; };

async function setModels(models, selected) {
  const sel = $('model');
  sel.replaceChildren();
  const { autoModel } = await chrome.storage.local.get('autoModel');
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = `Automatic — newest Gemini Flash${autoModel ? ` (currently ${autoModel})` : ''}`;
  sel.append(auto);
  for (const m of new Set([selected, ...models].filter(Boolean))) {
    const o = document.createElement('option');
    o.value = o.textContent = m;
    sel.append(o);
  }
  sel.value = selected || '';
}

const cfg = await getConfig();
$('provider').value = cfg.provider;
$('apiKey').value = cfg.apiKey;
$('accidentPrefix').value = cfg.accidentPrefix;
$('uppercase').checked = cfg.uppercase;
$('allowWrite').checked = cfg.allowWrite;
await setModels([], cfg.model || DEFAULTS.model);

const showTemplate = async () => {
  const { excelTemplateName, excelTemplateAt } = await chrome.storage.local.get(['excelTemplateName', 'excelTemplateAt']);
  $('templateInfo').textContent = excelTemplateName
    ? `Current template: ${excelTemplateName} (uploaded ${new Date(excelTemplateAt).toLocaleString()})`
    : 'No template uploaded.';
};
await showTemplate();

$('template').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return status('That is not an .xlsx file.', '#c62828');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  await chrome.storage.local.set({ excelTemplate: btoa(s), excelTemplateName: file.name, excelTemplateAt: Date.now() });
  await showTemplate();
  status('Template saved.');
};

$('load').onclick = async () => {
  const key = $('apiKey').value.trim();
  if (!key) return status('Enter the API key first.', '#c62828');
  status('Loading…', '#555');
  try {
    const models = (await listModels(key)).filter(m => /gemini/i.test(m));
    const best = await pickModel(key);
    await chrome.storage.local.set({ autoModel: best, autoModelAt: Date.now() });
    await setModels(models, $('model').value);
    status(`API key works — ${models.length} models available. Automatic choice: ${best}.`);
  } catch (e) {
    status(e.message, '#c62828');
  }
};

$('save').onclick = async () => {
  await chrome.storage.local.set({
    provider: $('provider').value,
    apiKey: $('apiKey').value.trim(),
    model: $('model').value,
    accidentPrefix: $('accidentPrefix').value,
    uppercase: $('uppercase').checked,
    allowWrite: $('allowWrite').checked,
  });
  status('Saved.');
};
