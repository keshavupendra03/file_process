// Isolated-world content script on the CRM: floating "Auto-fill" button + review panel.
// Works on the "Questionnaire" and "Vehicle Condition" tabs of an appraisal.
(() => {
  if (window.top !== window) return;
  const TAG = 'itgi-autofill';
  const norm = s => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();

  // ---------- bridge to page (Siebel) ----------
  let seq = 0;
  const waiting = new Map();
  window.addEventListener('message', ev => {
    const d = ev.data;
    if (ev.source !== window || !d || d.tag !== TAG || d.dir !== 'res') return;
    const w = waiting.get(d.id);
    if (!w) return;
    waiting.delete(d.id);
    d.ok ? w.resolve(d.value) : w.reject(new Error(d.error));
  });
  const bridge = (cmd, args, timeoutMs = 60000) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    window.postMessage({ tag: TAG, dir: 'req', id, cmd, args }, location.origin);
    setTimeout(() => { if (waiting.delete(id)) reject(new Error(`CRM did not respond (${cmd})`)); }, timeoutMs);
  });

  // ---------- tiny DOM helper (always textContent — never innerHTML with data) ----------
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  };

  // ---------- UI ----------
  const host = h('div', { id: 'itgi-autofill-host' });
  const root = host.attachShadow({ mode: 'open' });
  root.append(h('style', {}, `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: Segoe UI, Arial, sans-serif; }
    .fab { position: fixed; right: 18px; bottom: 18px; z-index: 2147483646; background: #0b7a3e; color: #fff;
      border: 0; border-radius: 22px; padding: 10px 16px; font-size: 13px; font-weight: 600; cursor: pointer;
      box-shadow: 0 2px 8px rgba(0,0,0,.3); }
    .fab:hover { background: #096332; }
    .panel { position: fixed; right: 18px; bottom: 66px; width: min(980px, calc(100vw - 36px)); max-height: calc(100vh - 90px);
      z-index: 2147483647; background: #fff; color: #222; border: 1px solid #bbb; border-radius: 8px;
      box-shadow: 0 6px 24px rgba(0,0,0,.3); display: none; flex-direction: column; font-size: 12px; }
    .panel.open { display: flex; }
    header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #ddd; background: #f4f7f5; border-radius: 8px 8px 0 0; }
    header b { font-size: 14px; flex: 1; }
    button.btn { border: 1px solid #0b7a3e; background: #0b7a3e; color: #fff; border-radius: 4px; padding: 6px 12px; cursor: pointer; font-size: 12px; }
    button.btn.secondary { background: #fff; color: #0b7a3e; }
    button.btn:disabled { opacity: .5; cursor: default; }
    .preview { background: #e8f0fe; border: 1px solid #8ab4f8; border-radius: 4px; padding: 6px 10px; margin-bottom: 8px; }
    .body { overflow: auto; padding: 10px 12px; }
    .log { font-family: Consolas, monospace; font-size: 11px; color: #444; white-space: pre-wrap; margin-bottom: 8px; }
    .checks { background: #fff4e5; border: 1px solid #f0b46b; border-radius: 4px; padding: 6px 10px; margin-bottom: 8px; }
    .err { background: #fde8e8; border: 1px solid #e08080; border-radius: 4px; padding: 6px 10px; margin-bottom: 8px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border-bottom: 1px solid #eee; padding: 4px 6px; text-align: left; vertical-align: top; }
    th { position: sticky; top: 0; background: #fafafa; font-weight: 600; }
    td.q { width: 24%; font-weight: 600; }
    td.cur { width: 18%; color: #555; }
    td.prop input { width: 100%; font-size: 12px; padding: 3px 4px; border: 1px solid #ccc; border-radius: 3px; }
    td.st { width: 14%; }
    .src { color: #777; font-size: 11px; margin-top: 2px; }
    .warn { color: #b25e00; font-size: 11px; margin-top: 2px; }
    tr.haswarn td.prop input { border-color: #e39a3b; background: #fffaf2; }
    .ok { color: #0b7a3e; } .diff { color: #b25e00; } .bad { color: #c62828; } .muted { color: #888; }
    details { margin-top: 10px; } pre { white-space: pre-wrap; font-size: 11px; background: #f7f7f7; padding: 6px; }
  `));
  const fab = h('button', { class: 'fab', onclick: togglePanel, title: `ITGI Auto-fill v${chrome.runtime.getManifest().version}` }, `⚡ Auto-fill v${chrome.runtime.getManifest().version}`);
  const titleEl = h('b', {}, 'Auto-fill');
  const runBtn = h('button', { class: 'btn', onclick: () => run(false) }, 'Read documents');
  const rerunBtn = h('button', { class: 'btn secondary', onclick: () => run(true) }, 'Re-read documents');
  const fillBtn = h('button', { class: 'btn', disabled: true, onclick: fill }, 'Fill selected into CRM');
  const dlBtn = h('button', { class: 'btn', disabled: true, onclick: downloadExcel, style: 'display:none' }, 'Download Excel');
  const hdrBtn = h('button', { class: 'btn secondary', onclick: runHeader }, 'Header fields');
  const fullBtn = h('button', { class: 'btn', onclick: () => fullAuto(), title: 'Header → Questionnaire → Vehicle Condition → Documents' }, '▶ Full auto');
  const copyBtn = h('button', { class: 'btn secondary', title: 'Copy the log to share it' }, 'Copy log');
  const body = h('div', { class: 'body' });
  const panel = h('div', { class: 'panel' },
    h('header', {}, titleEl, fullBtn, hdrBtn, runBtn, rerunBtn, fillBtn, dlBtn, copyBtn,
      h('button', { class: 'btn secondary', onclick: () => panel.classList.remove('open') }, 'Close')),
    body);
  root.append(fab, panel);
  document.documentElement.append(host);

  const SCREENS = {
    questionnaire: { title: 'Questionnaire auto-fill', labelHead: 'Question',
      // ~5–8 s per row (click, save, reload) — allow up to 10 minutes.
      fill: rows => bridge('fillQuestionnaire', { answers: Object.fromEntries(rows.map(r => [r.key, r.proposed.trim()])),
        replace: Object.fromEntries(rows.filter(r => r.replace).map(r => [r.key, r.current])), allowWrite: true }, 600000) },
    vehicle: { title: 'Vehicle Condition auto-fill', labelHead: 'Field', fill: rows => fillForm('vehicle', rows) },
    header: { title: 'Appraisal header fields', labelHead: 'Field', fill: rows => fillForm('header', rows) },
    claimdetail: { title: 'Excel checklist' },
    documents: { title: 'Documents status' },
  };
  const fillForm = (form, rows) => bridge('fillForm',
    { form, values: Object.fromEntries(rows.map(r => [r.key,
      { value: r.proposed.trim(), type: r.type, ...(r.replace ? { replace: r.current } : {}) }])), allowWrite: true }, 60000);

  // Adapt the header to the tab that is open.
  async function togglePanel() {
    if (panel.classList.toggle('open')) {
      try { setMode((await bridge('context', {}, 5000)).screen); } catch (_) { /* keep current */ }
    }
  }
  function setMode(screen) {
    const excel = screen === 'claimdetail';
    const header = screen === 'header';
    const docsTab = screen === 'documents';
    titleEl.textContent = screen ? SCREENS[screen].title : 'Auto-fill — open Questionnaire, Vehicle Condition, Documents or Claim Detail';
    runBtn.textContent = excel ? 'Prepare Excel' : docsTab ? 'Check documents' : 'Read documents';
    runBtn.style.display = header ? 'none' : '';
    rerunBtn.style.display = excel || header || docsTab ? 'none' : '';
    fillBtn.style.display = excel ? 'none' : '';
    fillBtn.textContent = docsTab ? 'Apply document statuses' : 'Fill selected into CRM';
    dlBtn.style.display = excel ? '' : 'none';
  }
  const ask = async msg => {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Extension did not respond');
    return r;
  };

  let state = null; // { screen, allowWrite, rows: [{key,label,current,proposed,source,warnings,skip,include,statusEl}] }
  let logEl = null;
  const errors = [];
  const stamp = () => new Date().toTimeString().slice(0, 8);
  const VERSION = chrome.runtime.getManifest().version;
  const log = t => {
    if (!logEl) return;
    if (!logEl.textContent) logEl.textContent = `${stamp()} extension v${VERSION}\n`;
    logEl.textContent += `${stamp()} ${t}\n`;
  };
  const showError = msg => { errors.push(`${stamp()} ERROR ${msg}`); body.prepend(h('div', { class: 'err' }, msg)); };
  copyBtn.onclick = async () => {
    const text = [`ITGI Auto-fill log — ${new Date().toLocaleString()}`, ...errors, (logEl && logEl.textContent) || ''].join('\n');
    try { await navigator.clipboard.writeText(text); copyBtn.textContent = '✓ Copied'; }
    catch (_) { copyBtn.textContent = 'Copy failed'; }
    setTimeout(() => { copyBtn.textContent = 'Copy log'; }, 2000);
  };

  async function run(force) {
    runBtn.disabled = rerunBtn.disabled = fillBtn.disabled = true;
    body.replaceChildren(logEl = h('div', { class: 'log' }));
    state = null;
    try {
      const ctx = await bridge('context');
      setMode(ctx.screen);
      if (!ctx.screen) throw new Error('Open the appraisal\'s "Questionnaire", "Vehicle Condition" or "Claim Detail" tab first.');
      log(`Job ${ctx.jobId || '?'} · Loss date (CRM) ${ctx.lossDate || 'not found'} · Reg # ${ctx.registration || 'not found'}`);
      if (ctx.screen === 'claimdetail') return await prepareExcel(ctx);
      if (ctx.screen === 'documents') return await prepareDocuments();

      let current = null;
      if (ctx.screen === 'questionnaire') {
        log('Reading current Questionnaire answers…');
        current = await bridge('readQuestionnaire');
        log(`${current.length} questions, ${current.filter(r => r.answer.trim()).length} already answered.`);
        if (ctx.jobId) ask({ type: 'cacheQuestionnaire', jobId: ctx.jobId, rows: current }).catch(() => {});
      }

      const result = await extract(ctx, force);
      if (result.type === 'manual') return showManual(ctx, current, result);
      await showResult(ctx, current, result);
    } catch (e) {
      showError(e.message);
    } finally {
      runBtn.disabled = rerunBtn.disabled = false;
    }
  }

  // Rows for a screen from a document result. current = Questionnaire rows (only for 'questionnaire').
  async function rowsFor(screen, current, result) {
    if (screen === 'questionnaire') {
      const { answers, checks } = result.questionnaire;
      return { checks, rows: current.map(c => {
        const a = answers[norm(c.question)];
        return mkRow(norm(c.question), c.question, c.answer, a || { value: '', source: 'Not handled by rules', warnings: [], skip: true });
      }) };
    }
    const { answers, checks } = result.vehicle;
    const cur = await bridge('readForm', { form: 'vehicle', fields: Object.keys(answers) });
    return { checks, rows: Object.entries(answers).map(([f, a]) => mkRow(f, a.label, cur[f] || '', a)) };
  }

  async function showResult(ctx, current, result) {
    const { rows, checks } = await rowsFor(ctx.screen, current, result);
    state = { screen: ctx.screen, allowWrite: result.allowWrite, rows };
    render(result, checks);
  }

  async function headerRows() {
    const { fields } = await ask({ type: 'headerFields' });
    const raw = await bridge('readForm', { form: 'header', fields });
    const res = await ask({ type: 'headerPreview', header: raw });
    log(`Invoice Date (CRM) ${raw['Invoice date'] || 'not set'}`);
    return { rows: Object.entries(res.answers).map(([f, a]) => mkRow(f, a.label, a.current, a)), checks: res.checks, allowWrite: res.allowWrite };
  }

  // ChatGPT (manual): files are saved; the user uploads them + the prompt to chatgpt.com and pastes the reply here.
  // onResult(result) runs after a reply is accepted (default: show the review table).
  function showManual(ctx, current, m, onResult, container = body) {
    const status = h('div', { class: 'src' }, 'Waiting for the reply…');
    const copyBtn = h('button', { class: 'btn', onclick: async () => {
      try { await navigator.clipboard.writeText(m.prompt); copyBtn.textContent = '✓ Prompt copied'; }
      catch (_) { promptBox.hidden = false; promptBox.select(); copyBtn.textContent = 'Press Ctrl+C'; }
    } }, '1. Copy prompt');
    const promptBox = h('textarea', { hidden: true, readOnly: true, value: m.prompt, style: 'width:100%;height:80px;font-size:11px' });
    const openBtn = h('button', { class: 'btn secondary', onclick: () => window.open('https://chatgpt.com/', '_blank') }, 'Open ChatGPT');
    const replyBox = h('textarea', {
      placeholder: '4. Paste ChatGPT\'s reply here (Ctrl+V)',
      style: 'width:100%;height:90px;font-family:Consolas,monospace;font-size:11px;margin-top:6px',
    });
    let busy = false;
    const tryParse = async () => {
      const text = replyBox.value.trim();
      if (!text || busy) return;
      busy = true;
      status.textContent = 'Reading the reply…';
      try {
        const { result } = await ask({ type: 'manualParse', ctx, text });
        log('ChatGPT reply accepted — the saved document files were deleted.');
        manualBox.remove();
        await (onResult ? onResult(result) : showResult(ctx, current, result));
      } catch (e) {
        status.textContent = '⚠ ' + e.message;
        status.className = 'warn';
      } finally {
        busy = false;
      }
    };
    replyBox.addEventListener('paste', () => setTimeout(tryParse, 0));
    replyBox.addEventListener('change', tryParse);

    const manualBox = h('div', { class: 'preview' },
      h('b', {}, 'ChatGPT step'),
      h('ol', { style: 'margin:6px 0 6px 18px;padding:0' },
        h('li', {}, 'Click ', h('b', {}, 'Copy prompt'), '.'),
        h('li', {}, 'In ChatGPT: click the attach (+) button → upload → in the file window go to ',
          h('b', {}, m.folder), ' → ', h('b', {}, 'Ctrl+A'), ' → ', h('b', {}, 'Enter'), '. (', m.files.join(', '), ')'),
        h('li', {}, 'Click in the message box → ', h('b', {}, 'Ctrl+V'), ' (the prompt) → ', h('b', {}, 'Enter'), '.'),
        h('li', {}, 'When it answers, click its copy icon, come back here and paste below.')),
      h('div', { style: 'display:flex;gap:8px' }, copyBtn, openBtn),
      promptBox, replyBox, status);
    container.append(manualBox);
  }

  // Appraisal header (shown above every tab): no documents needed, works from any tab.
  async function runHeader() {
    hdrBtn.disabled = fillBtn.disabled = true;
    body.replaceChildren(logEl = h('div', { class: 'log' }));
    state = null;
    try {
      const ctx = await bridge('context');
      if (!ctx.hasHeader) throw new Error('Open an appraisal first.');
      setMode('header');
      log(`Job ${ctx.jobId || '?'}`);
      const { rows, checks, allowWrite } = await headerRows();
      state = { screen: 'header', allowWrite, rows };
      render({}, checks);
    } catch (e) {
      showError(e.message);
    } finally {
      hdrBtn.disabled = false;
    }
  }

  function mkRow(key, label, current, a) {
    const r = { key, label, type: a.type || 'text', current: String(current || ''), proposed: a.value || '', source: a.source || '', warnings: a.warnings || [], skip: !!a.skip };
    // replace: an 'overwrite' field whose CRM value differs from the proposed one (e.g. Vehicle Condition Registration #)
    r.replace = !!a.overwrite && !!r.current.trim() && !!r.proposed && norm(r.current) !== norm(r.proposed);
    r.include = canFill(r) && !!r.proposed && !r.warnings.length;
    return r;
  }
  // Rows that may be written: empty in the CRM, or marked to replace.
  const canFill = r => !r.skip && (!r.current.trim() || r.replace);

  function extract(ctx, force) {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'autofill' });
      const ping = setInterval(() => { try { port.postMessage({ type: 'ping' }); } catch (_) {} }, 20000);
      let finished = false;
      const done = fn => v => { if (finished) return; finished = true; clearInterval(ping); try { port.disconnect(); } catch (_) {} fn(v); };
      const ok = done(resolve), fail = done(reject);
      port.onMessage.addListener(async msg => {
        if (msg.type === 'ready') {
          log('Opening View Photos/Doc…');
          try {
            const r = await bridge('openDocs');
            log(r.opened ? `Viewer window requested by Siebel after ${r.ms} ms (target "${r.target}") — waiting for it to load…`
              : `⚠ ${r.note} — waiting anyway…`);
          } catch (e) { fail(e); }
        } else if (msg.type === 'progress') log(msg.text);
        else if (msg.type === 'error') fail(new Error(msg.message));
        else if (msg.type === 'result' || msg.type === 'manual') ok(msg);
      });
      port.onDisconnect.addListener(() => fail(new Error('Extension background stopped — reload the page and try again.')));
      port.postMessage({ type: 'start', ctx, force });
    });
  }

  function render(result, checks, target = body) {
    const scr = SCREENS[state.screen];
    if (result.lossDate !== undefined) log(`Loss date used: ${result.lossDate || 'not found'}`);
    const parts = [];
    if (!state.allowWrite) parts.push(h('div', { class: 'preview' },
      'Preview mode — nothing will be written to the CRM. (Writing can be enabled in the extension settings.)'));
    if (checks.length) parts.push(h('div', { class: 'checks' }, h('b', {}, 'Check before filling:'),
      h('ul', {}, checks.map(c => h('li', {}, c)))));

    const tbody = h('tbody');
    for (const r of state.rows) {
      const filled = !!r.current.trim() && !r.replace;
      const cb = h('input', { type: 'checkbox', checked: r.include, disabled: filled || r.skip,
        onchange: e => { r.include = e.target.checked; } });
      const input = h('input', { value: r.proposed, disabled: filled || r.skip,
        oninput: e => { r.proposed = e.target.value; if (e.target.value && !r.include && !filled) { r.include = cb.checked = true; } } });
      let status;
      if (r.skip) status = h('span', { class: 'muted' }, 'Manual');
      else if (filled) status = norm(r.current) === norm(r.proposed)
        ? h('span', { class: 'ok' }, 'Kept · ✓ same as proposed')
        : h('span', { class: 'diff' }, 'Kept · differs from proposed');
      else if (r.replace) status = h('span', { class: 'diff' }, r.warnings.length ? 'Review · would replace' : 'Will replace');
      else status = h('span', { class: r.warnings.length ? 'diff' : 'muted' }, r.warnings.length ? 'Review' : 'Ready');
      r.statusEl = h('td', { class: 'st' }, status);
      tbody.append(h('tr', { class: r.warnings.length ? 'haswarn' : '' },
        h('td', {}, cb),
        h('td', { class: 'q' }, r.label),
        h('td', { class: 'cur' }, r.current || h('span', { class: 'muted' }, '—')),
        h('td', { class: 'prop' }, input, h('div', { class: 'src' }, r.source),
          r.warnings.map(w => h('div', { class: 'warn' }, '⚠ ' + w))),
        r.statusEl));
    }
    parts.push(h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fill'), h('th', {}, scr.labelHead),
      h('th', {}, 'Current in CRM'), h('th', {}, 'Proposed (editable)'), h('th', {}, 'Status'))), tbody));

    if (result.extracted) {
      const { claim, dl } = result.extracted;
      parts.push(h('details', {}, h('summary', {}, 'What the AI read'),
        h('pre', {}, JSON.stringify({ claim_form: claim, driving_licence: dl }, null, 2))));
    }

    target.append(...parts);
    fillBtn.textContent = state.allowWrite ? 'Fill selected into CRM' : 'Fill (disabled — preview mode)';
    fillBtn.disabled = !state.allowWrite || !state.rows.some(canFill);
  }

  // ---------- Excel checklist (Claim Detail tab) — only reads the CRM, writes a file ----------
  let excel = null; // { rows, fileName }

  async function prepareExcel(ctx) {
    dlBtn.disabled = true;
    const { fields, vehicleFields, conditionFields, headerFields } = await ask({ type: 'excelFields' });
    log('Reading Claim Detail and header amounts…');
    const claim = await bridge('readClaimDetail', { fields });
    const header = await bridge('readForm', { form: 'header', fields: headerFields });

    // Visit the other tabs (read-only) and come back to Claim Detail.
    let questionnaire = null;
    let vehicle = null;
    try {
      log('Reading Insured Vehicle Detail…');
      await bridge('gotoTab', { tab: 'Insured Vehicle Detail' }, 30000);
      Object.assign(claim, await bridge('readInsuredVehicle', { fields: vehicleFields }));
      log('Reading Questionnaire…');
      await bridge('gotoTab', { tab: 'Questionnaire' }, 30000);
      const qaRows = await bridge('readQuestionnaire');
      questionnaire = Object.fromEntries(qaRows.map(r => [r.question, r.answer]));
      if (ctx.jobId) ask({ type: 'cacheQuestionnaire', jobId: ctx.jobId, rows: qaRows }).catch(() => {});
      log('Reading Vehicle Condition…');
      await bridge('gotoTab', { tab: 'Vehicle Condition' }, 30000);
      vehicle = await bridge('readForm', { form: 'vehicle', fields: conditionFields });
    } catch (e) {
      showError(`${e.message} Values from that tab are marked below.`);
    } finally {
      try { await bridge('gotoTab', { tab: 'Claim Detail' }, 30000); } catch (_) { /* stay where we are */ }
    }

    const { rows, templateName } = await ask({ type: 'excelPreview', jobId: ctx.jobId, claim, questionnaire, vehicle, header });
    if (!templateName) showError('No Excel template uploaded yet — open the extension settings (click the extension icon) and upload it. You can still review the values below.');
    else log(`Template: ${templateName}`);
    excel = { rows, fileName: safeName(claim.insuredName || ctx.jobId || 'claim') + '.xlsx' };

    const tbody = h('tbody');
    for (const r of rows) {
      tbody.append(h('tr', { class: r.warnings.length ? 'haswarn' : '' },
        h('td', { class: 'q' }, `${r.sheet} ${r.ref}`),
        h('td', { class: 'q' }, r.label),
        h('td', { class: 'prop' },
          h('input', { value: r.value, placeholder: r.type === 'date' ? 'DD-MM-YYYY' : r.type === 'time' ? 'HH:MM:SS' : '',
            oninput: e => { r.value = e.target.value; } }),
          h('div', { class: 'src' }, r.source),
          r.warnings.map(w => h('div', { class: 'warn' }, '⚠ ' + w)))));
    }
    body.append(
      h('div', { class: 'preview' }, `Only the cells below are changed; everything else in the template stays as it is. File name: ${excel.fileName}`),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Cell'), h('th', {}, 'Field'), h('th', {}, 'Value (editable)'))), tbody));
    dlBtn.disabled = !templateName;
  }

  async function downloadExcel() {
    if (!excel) return;
    dlBtn.disabled = true;
    try {
      const { data } = await ask({ type: 'excelBuild', rows: excel.rows });
      const bin = atob(data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = h('a', { href: url, download: excel.fileName });
      root.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      log(`Downloaded ${excel.fileName}`);
    } catch (e) {
      showError(e.message);
    } finally {
      dlBtn.disabled = false;
    }
  }

  // Fill the chosen rows on the current screen, update their status cells.
  // Returns { ok, total }; throws if the run was stopped (so Full auto halts).
  async function applyFill(scr, chosen) {
    log(`Filling ${chosen.length} value(s)…`);
    const res = await scr.fill(chosen);
    let ok = 0;
    for (const r of chosen) {
      const st = res[r.key] || (res.__stopped ? 'not attempted (stopped)' : 'not found');
      if (st === 'filled') ok++;
      if (r.statusEl) r.statusEl.replaceChildren(h('span', { class: st === 'filled' ? 'ok' : st === 'kept' ? 'muted' : 'bad' }, st));
    }
    log(`Done: ${ok}/${chosen.length} filled.`);
    if (res.__stopped) {
      throw new Error(`Filling STOPPED after ${ok} value(s): ${res.__stopped}. Nothing after that was written. Press F5 and check the screen.`);
    }
    const failed = chosen.filter(r => res[r.key] && res[r.key] !== 'filled' && res[r.key] !== 'kept');
    return { ok, total: chosen.length, failed };
  }

  // ---------- Full auto: Header → Questionnaire (documents) → Vehicle Condition ----------
  // Fills only EMPTY fields that have a proposed value and NO warnings. Stops completely at the first problem.
  async function fullAuto() {
    const buttons = [fullBtn, hdrBtn, runBtn, rerunBtn, fillBtn, dlBtn];
    buttons.forEach(b => { b.disabled = true; });
    errors.length = 0;
    const manualSlot = h('div');
    const stepSlot = h('div');
    body.replaceChildren(logEl = h('div', { class: 'log' }), manualSlot, stepSlot);
    titleEl.textContent = 'Full auto';
    state = null;
    const review = []; // rows left for the user (warnings)
    const summary = [];
    const step = async (name, screen, rows, checks, result) => {
      stepSlot.replaceChildren();
      state = { screen, allowWrite: true, rows };
      render(result || {}, checks, stepSlot);
      fillBtn.disabled = true;
      for (const r of rows) if (canFill(r) && r.warnings.length) review.push(`${name}: ${r.label} — ${r.warnings[0]}`);
      const chosen = rows.filter(r => r.include && canFill(r) && r.proposed.trim());
      if (!chosen.length) { log(`${name}: nothing to fill.`); summary.push(`${name}: nothing to fill`); return; }
      const { ok, total, failed } = await applyFill(SCREENS[screen], chosen);
      summary.push(`${name}: ${ok}/${total} filled`);
      if (failed.length) throw new Error(`${name}: ${failed.map(r => `${r.label} (${(state.rows.find(x => x.key === r.key) || r).statusEl.textContent})`).join(', ')} — stopped before the next step.`);
    };

    try {
      const ctx0 = await bridge('context');
      if (!ctx0.hasHeader) throw new Error('Open an appraisal first.');
      const settings = await ask({ type: 'settings' });
      if (!settings.allowWrite) throw new Error('"Allow writing to CRM" is off in the extension settings — Full auto needs it on.');
      log(`Job ${ctx0.jobId || '?'} · Loss date ${ctx0.lossDate || '?'} · reading with ${settings.provider} · on tab "${ctx0.view}"`);

      // 0. Documents FIRST: Chrome only allows the viewer pop-up shortly after your click.
      log('— Step 0: documents');
      const ctxQ = { ...ctx0, screen: 'questionnaire' };
      const first = await extract(ctxQ, false);
      let resultReady;
      if (first.type === 'manual') {
        let resolveIt;
        resultReady = new Promise(r => { resolveIt = r; });
        showManual(ctxQ, null, first, async r => resolveIt(r), manualSlot);
        log('ChatGPT step is shown above — do it now; the header is filled meanwhile and the run continues after your paste.');
      } else {
        resultReady = Promise.resolve(first);
      }

      // 1. Header
      log('— Step 1/4: Header fields');
      const hdr = await headerRows();
      await step('Header', 'header', hdr.rows, hdr.checks);

      // 2. Questionnaire
      log('— Step 2/4: Questionnaire');
      await bridge('gotoTab', { tab: 'Questionnaire' }, 30000);
      const ctx = { ...(await bridge('context')), screen: 'questionnaire' };
      const current = await bridge('readQuestionnaire', {}, 120000);
      log(`${current.length} questions, ${current.filter(r => r.answer.trim()).length} already answered.`);
      if (ctx.jobId) ask({ type: 'cacheQuestionnaire', jobId: ctx.jobId, rows: current }).catch(() => {});
      if (first.type === 'manual') log('Waiting for the ChatGPT reply (paste it in the box above)…');
      const result = await resultReady;
      const qa = await rowsFor('questionnaire', current, result);
      await step('Questionnaire', 'questionnaire', qa.rows, qa.checks, result);

      // 3. Vehicle Condition (reuses the same document result)
      log('— Step 3/4: Vehicle Condition');
      await bridge('gotoTab', { tab: 'Vehicle Condition' }, 30000);
      const vc = await rowsFor('vehicle', null, result);
      await step('Vehicle Condition', 'vehicle', vc.rows, vc.checks, result);

      // 4. Documents tab statuses
      log('— Step 4/4: Documents');
      await bridge('gotoTab', { tab: 'Documents' }, 30000);
      stepSlot.replaceChildren();
      const { changes } = await prepareDocuments(stepSlot);
      fillBtn.disabled = true;
      if (!changes) { log('Documents: nothing to change.'); summary.push('Documents: nothing to change'); }
      else { await applyDocuments(stepSlot); summary.push(`Documents: ${changes} change(s) applied`); }

      body.prepend(h('div', { class: 'preview' }, h('b', {}, '✓ Full auto finished. '), summary.join(' · '),
        review.length ? h('div', { class: 'warn', style: 'margin-top:6px' }, `Left for you to check (${review.length}):`,
          h('ul', {}, review.map(t => h('li', {}, t)))) : null));
    } catch (e) {
      showError(e.message);
      if (summary.length) log('Completed before the stop: ' + summary.join(' · '));
    } finally {
      buttons.forEach(b => { b.disabled = false; });
      fillBtn.disabled = true;
    }
  }

  const safeName = s => String(s).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'claim';

  // ---------- Documents tab ----------
  const docTable = rows => h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Document'), h('th', {}, 'Status now'), h('th', {}, 'Plan'), h('th', {}, ''))),
    h('tbody', {}, rows.map(r => h('tr', {},
      h('td', { class: 'q' }, r.title),
      h('td', { class: 'cur' }, r.status || '—'),
      h('td', {}, r.action),
      h('td', {}, r.ok === undefined ? '' : r.ok ? h('span', { class: 'ok' }, '✓') : h('span', { class: 'bad' }, `✗ expected ${r.expect}`))))));

  async function prepareDocuments(target = body) {
    log('Reading the Documents list…');
    const list = await bridge('readDocuments', {}, 120000);
    const plan = await ask({ type: 'docPlan', docs: list });
    const changes = plan.rows.filter(r => !/^already|^keep/.test(r.action));
    log(`${list.length} documents, ${changes.length} change(s) planned.`);
    state = { screen: 'documents', allowWrite: plan.allowWrite, rules: plan.rules, plan: plan.rows, rows: [] };
    if (!plan.allowWrite) target.append(h('div', { class: 'preview' }, 'Preview mode — nothing will be written to the CRM. (Writing can be enabled in the extension settings.)'));
    target.append(docTable(plan.rows));
    fillBtn.disabled = !plan.allowWrite || !changes.length;
    return { changes: changes.length };
  }

  // Runs the Documents steps; shows the result table. Throws if stopped (Full auto halts).
  async function applyDocuments(target = body) {
    log('Applying document statuses (Waive Doc → Change Records RECEIVED → NOT REQUIRED)…');
    const res = await bridge('processDocuments', { rules: state.rules, allowWrite: true }, 600000);
    for (const s of res.steps) log('  ' + s);
    const after = res.final || await bridge('readDocuments', {}, 120000);
    const check = await ask({ type: 'docCheck', before: state.plan, after, locked: res.locked || [] });
    target.querySelectorAll('table').forEach(t => t.remove());
    target.append(docTable(check.rows));
    const bad = check.rows.filter(r => !r.ok);
    if (res.__stopped) throw new Error(`Documents STOPPED: ${res.__stopped}`);
    if (bad.length) throw new Error(`Documents: ${bad.length} not as expected — ${bad.map(r => `${r.title} (${r.status || '—'})`).join(', ')}`);
    log('Documents: all statuses as expected.');
    return { ok: true };
  }

  async function fill() {
    if (state && state.screen === 'documents') {
      if (!state.allowWrite) return;
      fillBtn.disabled = runBtn.disabled = true;
      try { await applyDocuments(); } catch (e) { showError(e.message); } finally { runBtn.disabled = false; }
      return;
    }
    if (!state || !state.allowWrite) return;
    const scr = SCREENS[state.screen];
    const chosen = state.rows.filter(r => r.include && canFill(r) && r.proposed.trim());
    if (!chosen.length) { showError('Nothing selected to fill.'); return; }
    fillBtn.disabled = runBtn.disabled = rerunBtn.disabled = true;
    try {
      await applyFill(scr, chosen);
    } catch (e) {
      showError(e.message);
    } finally {
      runBtn.disabled = rerunBtn.disabled = false;
    }
  }
})();
