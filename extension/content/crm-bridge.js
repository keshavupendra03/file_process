// Runs in the page's MAIN world so it can use Siebel Open UI (SiebelApp).
// The isolated content script (crm.js) talks to it with window.postMessage.
//
// SAFETY: the CRM is live. Read commands never change data. Write commands (fill*) refuse to run
// unless the caller passes allowWrite: true, which crm.js only does when the user has enabled
// "Allow writing to CRM" in the extension settings.
(() => {
  const TAG = 'itgi-autofill';
  const QA_APPLET = 'ITGI Claims Coverage Generic Detail List Applet'; // shown as "Questionnaire"
  const VC_APPLET = 'ITGI Claims Vehicle Condition Form Applet';      // "Vehicle Condition"
  const FORM_APPLET = 'ITGI Claims Appraisal Form Applet with GST';    // appraisal header
  const CD_APPLET = 'ITGI INS Claims Form Applet';                     // "Claim Detail"
  const IV_APPLET = 'ITGI INS Claims Insured Vehicle Form Applet';     // "Insured Vehicle Detail"
  const DOC_APPLET = 'ITGI Claims Appraisal Document List Applet';     // "Documents"
  const F_T = 'ITGI Title';
  const F_S = 'ITGI Attachment Status';
  const TABS = { 'Claim Detail': CD_APPLET, 'Insured Vehicle Detail': IV_APPLET, 'Questionnaire': QA_APPLET, 'Vehicle Condition': VC_APPLET, 'Documents': DOC_APPLET };
  const FORMS = { vehicle: VC_APPLET, header: FORM_APPLET };

  // Panel display value -> value typed into the Siebel control, and the canonical value Siebel stores.
  function convert(type, display) {
    const v = String(display || '').trim();
    if (type === 'date') {
      const m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
      if (!m) throw new Error(`Date "${v}" must be DD-MM-YYYY`);
      const [dd, mm, yyyy] = [m[1].padStart(2, '0'), m[2].padStart(2, '0'), m[3]];
      let fmt = 'DD/MM/YYYY';
      try { fmt = SiebelApp.S_App.LocaleObject.GetDateFormat() || fmt; } catch (_) {}
      return { ui: fmt.replace('DD', dd).replace('MM', mm).replace('YYYY', yyyy), canonical: `${mm}/${dd}/${yyyy}` };
    }
    if (type === 'time') {
      const m = v.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
      if (!m) throw new Error(`Time "${v}" must be like 06:00 PM`);
      let h = +m[1];
      if (m[4]) h = (h % 12) + (m[4].toUpperCase() === 'PM' ? 12 : 0);
      return { ui: v, canonical: `${String(h).padStart(2, '0')}:${m[2]}:${m[3] || '00'}` };
    }
    return { ui: v, canonical: v };
  }
  const F_Q = 'ITGI Question';
  const F_A = 'ITGI Answer';

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();

  const view = () => window.SiebelApp && SiebelApp.S_App && SiebelApp.S_App.GetActiveView();
  const applet = name => { const v = view(); return v && v.GetApplet(name); };
  const qa = () => applet(QA_APPLET);
  const records = () => qa().GetPModel().Get('GetRecordSet') || [];
  const firstQ = () => (records()[0] || {})[F_Q];
  const field = (a, f) => { try { return a.GetBusComp().GetFieldValue(f); } catch (_) { return null; } };
  const controlFor = (a, f) => Object.values(a.GetControls()).find(c => c.GetFieldName && c.GetFieldName() === f);

  // True if anything on the current screen is unsaved. Leaving a Siebel view auto-saves pending
  // changes, so we never switch tabs while this is true.
  function hasPendingChanges() {
    const v = view();
    if (!v) return false;
    return Object.values(v.GetAppletMap()).some(a => {
      try {
        const bc = a.GetBusComp();
        return (a.HasPendingCommit && a.HasPendingCommit()) || (bc && (bc.IsCommitPending() || bc.IsInsertPending()));
      } catch (_) { return false; }
    });
  }

  // While a write runs, CRM pop-ups (window.alert) are recorded instead of blocking, so the run can
  // stop at the first one rather than carrying on after the user clicks OK.
  async function withAlertCapture(fn) {
    const alerts = [];
    const orig = window.alert;
    window.alert = msg => { alerts.push(String(msg)); };
    try { return await fn(alerts); } finally { window.alert = orig; }
  }

  // Click the Answer cell of grid row i (record i on the current page) and return its editor input,
  // but only if: the row shows question q, the grid's active cell is that row's Answer cell,
  // the editor sits inside that cell, and Siebel's current record is q.
  async function openAnswerEditor(i, q) {
    const grid = document.querySelector('table.ui-jqgrid-btable[summary="Questionnaire"]');
    if (!grid || !window.$) return null;
    const $g = $(grid);
    const cols = $g.jqGrid('getGridParam', 'colModel').map(c => c.name);
    const qCol = cols.indexOf('Question'), aCol = cols.indexOf('Answer');
    const row = grid.querySelectorAll('tr.jqgrow')[i];
    if (!row || qCol < 0 || aCol < 0) return null;
    if (norm(row.children[qCol].textContent) !== q) return null;
    const td = row.children[aCol];
    const click = () => { for (const t of ['mousedown', 'mouseup', 'click']) td.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
    // Siebel fetches the row from the server on click and can freeze the page for seconds,
    // so wait by the clock (not by a fixed number of checks).
    const t0 = Date.now();
    let reclicked = false;
    click();
    while (Date.now() - t0 < 8000) {
      await sleep(150);
      const ed = td.querySelector(`input[name="Answer"], textarea[name="Answer"]`);
      const iRow = $g.jqGrid('getGridParam', 'iRow');
      const onRow = norm(field(qa(), F_Q)) === q;
      if (ed && String(iRow) === row.id && onRow) return ed;
      // Row is selected but no editor yet: one more click opens it (as a user would click again).
      if (!reclicked && onRow && !ed && Date.now() - t0 > 3000) { reclicked = true; click(); }
    }
    return null;
  }

  // The visible input/textarea of a form field.
  function inputFor(a, f) {
    const ctrl = controlFor(a, f);
    const name = ctrl && ctrl.GetInputName && ctrl.GetInputName();
    return name ? document.querySelector(`input[name="${name}"], textarea[name="${name}"], select[name="${name}"]`) : null;
  }

  // Undo unsaved edits on a form applet. Returns true if nothing is pending afterwards.
  async function undoForm(appletName) {
    try {
      const a = applet(appletName);
      if (a && a.CanInvokeMethod('UndoRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'UndoRecord', null, false);
    } catch (_) {}
    await sleep(500);
    return !hasPendingChanges();
  }

  // Undo an unsaved edit on the Questionnaire. Returns true if nothing is pending afterwards.
  async function undoPending() {
    try {
      const a = qa();
      if (a && a.CanInvokeMethod('UndoRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'UndoRecord', null, false);
    } catch (_) {}
    await sleep(400);
    return !hasPendingChanges();
  }

  async function switchTab(tab) {
    const target = TABS[tab];
    if (!target) throw new Error(`Unknown tab ${tab}`);
    if (applet(target)) return true;
    if (hasPendingChanges()) throw new Error('This screen has unsaved changes. Save or undo them first — switching tabs would save them.');
    const el = [...document.querySelectorAll('[role=tab]')].find(t => t.textContent.trim() === tab);
    if (el) {
      (el.querySelector('a') || el).click();
    } else {
      // Tab hidden in the overflow drop-down
      const opt = [...document.querySelectorAll('select option')].find(o => o.textContent.trim() === tab);
      if (!opt) throw new Error(`Tab "${tab}" not found on this screen.`);
      opt.parentElement.value = opt.value;
      opt.parentElement.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      await sleep(150);
      if (applet(target)) {
        await sleep(300);
        if (target === QA_APPLET) await waitForRows();
        else if (target === DOC_APPLET) await docs.waitRows();
        else await waitForBoxes(target);
        return true;
      }
    }
    throw new Error(`Tab "${tab}" did not open.`);
  }

  // ---------- Generic list helpers (used for the Documents list) ----------
  function listOps(appletName, keyField) {
    const ap = () => applet(appletName);
    const recs = () => (ap() && ap().GetPModel().Get('GetRecordSet')) || [];
    const firstKey = () => (recs()[0] || {})[keyField];
    async function nav(m) {
      const a = ap();
      if (!a || !a.CanInvokeMethod(m)) return false;
      const before = firstKey();
      a.GetPModel().ExecuteMethod('InvokeMethod', m, null, false);
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) { await sleep(120); if (firstKey() !== before) return true; }
      return false;
    }
    async function gotoFirst() { while (await nav('GotoPreviousSet')) { /* back to page 1 */ } }
    async function waitRows() {
      const t0 = Date.now();
      let last = null, since = 0;
      while (Date.now() - t0 < 10000) {
        const rs = recs();
        const sig = rs.length ? `${rs.length}|${rs[0][keyField]}` : null;
        if (sig && sig === last) { if (Date.now() - since > 400) return true; } else { last = sig; since = Date.now(); }
        await sleep(150);
      }
      return false;
    }
    // Page index of the row whose keyField == key (from page 1), or -1.
    async function findRow(key) {
      await waitRows();
      await gotoFirst();
      let i = recs().findIndex(r => norm(r[keyField]) === norm(key));
      for (let p = 0; i < 0 && p < 20; p++) {
        if (!(await nav('GotoNextSet'))) break;
        i = recs().findIndex(r => norm(r[keyField]) === norm(key));
      }
      return i;
    }
    async function readAll(fields) {
      await waitRows();
      await gotoFirst();
      const out = [], seen = new Set();
      for (let p = 0; p < 20; p++) {
        for (const r of recs()) {
          const k = norm(r[keyField]);
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, r[f] || ''])));
        }
        if (!(await nav('GotoNextSet'))) break;
      }
      await gotoFirst();
      return out;
    }
    return { ap, recs, nav, gotoFirst, waitRows, findRow, readAll };
  }
  const docs = listOps(DOC_APPLET, F_T);

  async function reloadDocuments() {
    await switchTab('Insured Vehicle Detail');
    await switchTab('Documents');
  }

  // Select row i (current page) of the Documents list as the ONLY selected row; verify it.
  async function selectDocRow(i, title) {
    const C = SiebelApp.Constants;
    try { docs.ap().GetPModel().OnControlEvent(C.get('PHYEVENT_SELECT_ROW'), i, false, false); } catch (_) {}
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      await sleep(150);
      const a = docs.ap();
      const sel = a.GetPModel().Get('GetRowsSelectedArray') || [];
      const nSel = sel.filter(Boolean).length;
      if (norm(field(a, F_T)) === norm(title) && nSel === 1 && sel[i]) return true;
    }
    return false;
  }

  // Click a cell of grid `summary` (row i on the current page) and return its editor, but only if the row's
  // key column shows `key`, the grid's active cell is that row, and isCurrent() confirms Siebel's current record.
  async function openCellEditor(summary, i, keyCol, key, editCol, isCurrent) {
    const grid = document.querySelector(`table.ui-jqgrid-btable[summary="${summary}"]`);
    if (!grid || !window.$) return null;
    const $g = $(grid);
    const cols = $g.jqGrid('getGridParam', 'colModel').map(c => c.name);
    const kIdx = cols.indexOf(keyCol), eIdx = cols.indexOf(editCol);
    const row = grid.querySelectorAll('tr.jqgrow')[i];
    if (!row || kIdx < 0 || eIdx < 0 || norm(row.children[kIdx].textContent) !== norm(key)) return null;
    const td = row.children[eIdx];
    const click = () => { for (const t of ['mousedown', 'mouseup', 'click']) td.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
    const editor = () => td.querySelector(`input[name="${editCol}"], textarea[name="${editCol}"], select[name="${editCol}"]`)
      || [...td.querySelectorAll('input,textarea,select')].find(e => e.type !== 'checkbox' && e.type !== 'hidden');
    const t0 = Date.now();
    let reclicked = false;
    click();
    while (Date.now() - t0 < 8000) {
      await sleep(150);
      const ed = editor();
      const onRow = isCurrent();
      if (ed && String($g.jqGrid('getGridParam', 'iRow')) === row.id && onRow) return ed;
      if (!reclicked && onRow && !ed && Date.now() - t0 > 3000) { reclicked = true; click(); }
    }
    return null;
  }

  // Siebel "Change Records" on the currently selected rows: Field 1 = fieldLabel, Value 1 = value.
  // Checks both boxes before pressing OK; cancels otherwise. Returns true or an error message.
  async function changeRecords(fieldLabel, value, alerts) {
    const a = docs.ap();
    if (!a.CanInvokeMethod('ChangeRecords')) return '"Change Records" is not available here';
    const visible = () => [...document.querySelectorAll('.ui-dialog, [role=dialog]')].filter(d => d.offsetParent !== null);
    const before = new Set(visible());
    a.GetPModel().ExecuteMethod('InvokeMethod', 'ChangeRecords', null, false);
    let dlg = null;
    const t0 = Date.now();
    while (!dlg && Date.now() - t0 < 8000) { await sleep(150); dlg = visible().find(d => !before.has(d) && /Change Records/.test(d.textContent)); }
    if (!dlg) return 'the Change Records window did not open — nothing changed';
    const btn = label => [...dlg.querySelectorAll('button,[role=button]')].find(b => (b.getAttribute('aria-label') || b.textContent || '').trim() === label);
    const cancel = async () => { const c = btn('Change Records:Cancel'); if (c) c.click(); await sleep(800); };
    const fieldBox = dlg.querySelector('input[aria-label="Field 1"]');
    const valueBox = dlg.querySelector('input[aria-label="Value 1"]');
    if (!fieldBox || !valueBox) { await cancel(); return 'the Change Records window looks different than expected — cancelled, nothing changed'; }
    // The Field box only registers a choice picked from its drop-down list (typing shows text but selects nothing).
    const picked = await pickFromList(fieldBox, fieldLabel);
    if (picked !== true) { await cancel(); return `Change Records: ${picked} — cancelled, nothing changed`; }
    await typeInto(valueBox, value);
    const others = ['Field 2', 'Field 3', 'Field 4'].map(l => dlg.querySelector(`input[aria-label="${l}"]`)).filter(e => e && e.value.trim());
    if (alerts.length || norm(fieldBox.value) !== norm(fieldLabel) || norm(valueBox.value) !== norm(value) || others.length) {
      const why = alerts.length ? `CRM said: "${alerts.join(' | ')}"` : `the window shows "${fieldBox.value}" = "${valueBox.value}"`;
      await cancel();
      return `${why} — cancelled, nothing changed`;
    }
    const ok = btn('Change Records:OK');
    if (!ok) { await cancel(); return 'OK button not found — cancelled'; }
    ok.click();
    const t1 = Date.now();
    while (Date.now() - t1 < 15000 && visible().includes(dlg) && !alerts.length) await sleep(200);
    if (alerts.length) return `CRM said after Change Records: "${alerts.join(' | ')}" — press F5 and check the statuses`;
    if (visible().includes(dlg)) { await cancel(); return 'the Change Records window did not close — cancelled'; }
    await sleep(800);
    return true;
  }

  // Open a Siebel combobox's drop-down (its arrow) and click the item whose text is exactly `text`.
  // Returns true, or a message naming what the list offered.
  async function pickFromList(box, text) {
    const arrow = box.parentElement && box.parentElement.querySelector('.siebui-icon-dropdown');
    if (!arrow) return 'the box has no drop-down';
    const menus = () => [...document.querySelectorAll('ul.ui-autocomplete, ul.ui-menu')].filter(u => u.offsetParent !== null);
    arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    arrow.click();
    let items = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      await sleep(200);
      const m = menus();
      items = m.length ? [...m[m.length - 1].querySelectorAll('li.ui-menu-item')] : [];
      if (items.length) break;
    }
    const li = items.find(x => x.textContent.trim() === text);
    if (!li) {
      try { $(box).autocomplete('close'); } catch (_) {}
      return `"${text}" is not in the list (offered: ${items.map(x => x.textContent.trim()).join(', ') || 'nothing'})`;
    }
    for (const t of ['mouseover', 'mouseenter', 'mousedown', 'mouseup']) li.dispatchEvent(new MouseEvent(t, { bubbles: true }));
    li.click();
    await sleep(800);
    return box.value.trim() === text ? true : `picked "${text}" but the box shows "${box.value}"`;
  }

  // Type into a box like a user (focus → value → change → blur).
  async function typeInto(el, value) {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    await sleep(700);
  }

  // A form applet exists in Siebel before its boxes are drawn on screen. Wait until at least one
  // of its field boxes is in the page and visible.
  async function waitForBoxes(appletName) {
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      const a = applet(appletName);
      if (a) {
        const visible = Object.values(a.GetControls()).some(c => {
          const f = c.GetFieldName && c.GetFieldName();
          const el = f && inputFor(a, f);
          return el && el.offsetParent !== null;
        });
        if (visible) { await sleep(300); return true; }
      }
      await sleep(150);
    }
    return false;
  }

  // The Questionnaire applet appears before its rows arrive from the server. Looking for a question
  // in that gap gave "question not found"; wait (by the clock) until the rows are there and settled.
  async function waitForRows() {
    const t0 = Date.now();
    let last = null, stableSince = 0;
    while (Date.now() - t0 < 10000) {
      const a = qa();
      const rs = a ? (a.GetPModel().Get('GetRecordSet') || []) : [];
      const sig = rs.length ? `${rs.length}|${rs[0][F_Q]}` : null;
      if (sig && sig === last) { if (Date.now() - stableSince > 400) return true; }
      else { last = sig; stableSince = Date.now(); }
      await sleep(150);
    }
    return false;
  }

  // Fresh copy of the Questionnaire rows from the server: leave the tab and come back.
  // (Never use ExecuteQuery here — on this CRM it ended the login session.)
  async function reloadQuestionnaire() {
    await switchTab('Insured Vehicle Detail');
    await switchTab('Questionnaire');
  }

  function requireWrite(args) {
    if (!args || args.allowWrite !== true) throw new Error('Writing to the CRM is disabled (preview mode). Enable it in the extension settings.');
  }

  async function nav(method) {
    const a = qa();
    if (!a.CanInvokeMethod(method)) return false;
    const before = firstQ();
    a.GetPModel().ExecuteMethod('InvokeMethod', method, null, false);
    for (let i = 0; i < 60; i++) { await sleep(100); if (firstQ() !== before) return true; }
    return false;
  }

  async function gotoFirst() {
    if (qa().CanInvokeMethod('GotoFirstSet')) await nav('GotoFirstSet');
    else while (await nav('GotoPreviousSet')) { /* back to page 1 */ }
  }

  // Visit every page; cb(record, rowIndex) per row. Pages can overlap, so dedupe by question.
  async function eachRow(cb) {
    const seen = new Set();
    await waitForRows();
    await gotoFirst();
    for (let page = 0; page < 20; page++) {
      const rs = records();
      for (let i = 0; i < rs.length; i++) {
        const q = norm(rs[i][F_Q]);
        if (seen.has(q)) continue;
        seen.add(q);
        await cb(rs[i], i);
      }
      if (!(await nav('GotoNextSet'))) break;
    }
    await gotoFirst();
  }

  const commands = {
    context() {
      const v = view();
      const form = applet(FORM_APPLET);
      return {
        view: v && v.GetName(),
        screen: qa() ? 'questionnaire' : applet(VC_APPLET) ? 'vehicle' : applet(CD_APPLET) ? 'claimdetail' : applet(DOC_APPLET) ? 'documents' : null,
        jobId: form ? field(form, 'Id') : null,
        claimId: form ? field(form, 'Claim Id') : null, // the document viewer's title may show this instead of the job
        lossDate: form ? field(form, 'Loss Date') : null,
        registration: form ? field(form, 'ITGI Claims Intimated Registration #') : null,
        hasPhotoButton: !!document.querySelector('button[aria-label$="View Photos/Doc"]'),
        hasHeader: !!form,
      };
    },

    async readQuestionnaire() {
      const rows = [];
      await eachRow(r => { rows.push({ question: norm(r[F_Q]), answer: r[F_A] || '', mandatory: r['ITGI Mandatory Flag'] }); });
      return rows;
    },

    // form: 'vehicle' | 'header'; fields: [fieldName] -> { fieldName: raw Siebel value }
    readForm({ form, fields }) {
      const a = applet(FORMS[form]);
      if (!a) throw new Error(form === 'vehicle' ? 'Open the "Vehicle Condition" tab first.' : 'Appraisal header not found on this screen.');
      return Object.fromEntries(fields.map(f => [f, field(a, f) ?? '']));
    },

    // fields: { key: siebelFieldName } -> { key: value }
    readClaimDetail({ fields }) {
      const a = applet(CD_APPLET);
      if (!a) throw new Error('Open the "Claim Detail" tab first.');
      return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, field(a, f) ?? '']));
    },

    readInsuredVehicle({ fields }) {
      const a = applet(IV_APPLET);
      if (!a) throw new Error('Insured Vehicle Detail is not open.');
      return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, field(a, f) ?? '']));
    },

    // Read-only navigation between the appraisal's sub-tabs.
    gotoTab({ tab }) { return switchTab(tab); },

    // Click "View Photos/Doc" and report whether Siebel's window.open worked or Chrome blocked it.
    async openDocs() {
      const btn = document.querySelector('button[aria-label$="View Photos/Doc"]');
      if (!btn) throw new Error('"View Photos/Doc" button not found on this screen.');
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') throw new Error('"View Photos/Doc" is disabled on this screen.');
      const orig = window.open;
      let call = null;
      window.open = function (...args) {
        const w = orig.apply(this, args);
        call = { blocked: !w, target: String(args[1] || '') };
        return w;
      };
      const t0 = Date.now();
      try {
        btn.click();
        while (!call && Date.now() - t0 < 6000) await sleep(100);
      } finally {
        window.open = orig;
      }
      if (!call) return { opened: false, ms: Date.now() - t0, note: 'Siebel did not try to open a window within 6 s' };
      if (call.blocked) {
        throw new Error('Chrome BLOCKED the document pop-up. Click the "pop-up blocked" icon at the right end of the address bar → "Always allow pop-ups and redirects from sso.iffcotokio.co.in" → Done, then run again.');
      }
      return { opened: true, ms: Date.now() - t0, target: call.target };
    },

    // answers: { NORMALISED QUESTION: value }. Only empty answers are written (existing answers are kept).
    //
    // Safety (after the SBL-DAT-00523 incident, where row selection silently failed and every value
    // went into one row):
    //   - before each write, the CRM's *current record* must be the intended question, else STOP;
    //   - each row is saved and read back on its own before moving to the next;
    //   - after each save the Questionnaire is reloaded (tab away and back): the CRM updates records on
    //     the server after a save, so the next row's cached copy is stale and saving it gives SBL-DAT-00523;
    //   - any CRM message (alert) or mismatch STOPS the whole run — nothing further is written,
    //     and we don't navigate (navigation would try to save a half-written row again).
    async fillQuestionnaire(args) {
      requireWrite(args);
      const { answers } = args;
      // replace: { question: old answer } — overwrite only while the row still shows exactly that old answer.
      const replace = args.replace || {};
      const existing = (q, ans) => {
        const now = norm(ans);
        if (!now) return null;
        if (q in replace && now === norm(replace[q])) return null; // allowed to overwrite
        return q in replace ? `kept (CRM now shows "${ans}", not "${replace[q]}")` : 'kept';
      };
      if (!qa()) throw new Error('Open the Questionnaire tab first.');
      if (hasPendingChanges()) throw new Error('The Questionnaire has unsaved changes. Save or undo them (or press F5) before filling.');
      if (!controlFor(qa(), F_A)) throw new Error('Answer column not found on the Questionnaire.');
      const C = SiebelApp.Constants;
      const results = {};
      const current = (f) => norm(field(qa(), f));
      const targets = Object.keys(answers);

      return withAlertCapture(async alerts => {
        const stop = (q, why) => { results[q] = 'STOPPED: ' + why; results.__stopped = why; return results; };
        const crmSaid = () => alerts.length ? `CRM said: "${alerts.join(' | ')}"` : null;

        for (let t = 0; t < targets.length; t++) {
          const q = targets[t];

          // 0. Find the row (fresh data), paging from the start. If it isn't found, reload once and retry.
          const locate = async () => {
            await waitForRows();
            await gotoFirst();
            let idx = records().findIndex(r => norm(r[F_Q]) === q);
            for (let page = 0; idx < 0 && page < 20; page++) {
              if (!(await nav('GotoNextSet'))) break;
              idx = records().findIndex(r => norm(r[F_Q]) === q);
            }
            return idx;
          };
          let i = await locate();
          if (i < 0 && !crmSaid()) {
            try { await reloadQuestionnaire(); } catch (e) { return stop(q, e.message); }
            i = await locate();
          }
          if (crmSaid()) return stop(q, crmSaid());
          if (i < 0) { results[q] = 'question not found'; continue; }
          { const k = existing(q, records()[i][F_A]); if (k) { results[q] = k; continue; } }

          // 1. Click the row's Answer cell, like a user. This moves BOTH the grid's active cell and
          //    Siebel's current record. (Selecting via the presentation model alone left the grid's
          //    editor on another row, whose text then got saved — incident 2026-11-29.)
          const ed = await openAnswerEditor(i, q);
          if (crmSaid()) return stop(q, crmSaid());
          if (!ed) return stop(q, `could not open the Answer box on row "${q}" — nothing written`);
          { const k = existing(q, field(qa(), F_A)); if (k) { results[q] = k; continue; } } // answered meanwhile

          // 2. Type the value and confirm the cell (Enter), exactly as a user would.
          ed.focus();
          ed.value = answers[q];
          ed.dispatchEvent(new Event('input', { bubbles: true }));
          ed.dispatchEvent(new Event('change', { bubbles: true }));
          ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          await sleep(400);

          // 2b. BEFORE saving: Siebel must hold our value on the intended question. Otherwise undo + stop.
          if (crmSaid() || current(F_Q) !== q || current(F_A) !== norm(answers[q])) {
            const why = crmSaid() || `before saving, Siebel showed "${field(qa(), F_A) || ''}" on "${field(qa(), F_Q) || ''}"`;
            const undone = await undoPending();
            return stop(q, `${why} — ${undone ? 'change undone, nothing saved' : 'could NOT undo: press F5 and do not save'}`);
          }

          // 3. Save this row now and read it back.
          if (qa().CanInvokeMethod('WriteRecord')) qa().GetPModel().ExecuteMethod('InvokeMethod', 'WriteRecord', null, false);
          await sleep(600);
          if (crmSaid()) return stop(q, crmSaid() + ' — press F5, check this row, then try again');
          if (current(F_Q) !== q || current(F_A) !== norm(answers[q])) {
            return stop(q, `after saving, the row shows "${field(qa(), F_A) || ''}" — stopped`);
          }
          results[q] = 'filled';

          // 4. Reload so the next row is fresh.
          if (t < targets.length - 1) {
            try { await reloadQuestionnaire(); } catch (e) { return stop(q + ' (reload)', e.message); }
            if (crmSaid()) return stop(q + ' (reload)', crmSaid());
          }
        }
        await gotoFirst();
        return results;
      });
    },

    readDocuments() {
      if (!docs.ap()) throw new Error('Open the "Documents" tab first.');
      return docs.readAll({ title: F_T, status: F_S });
    },

    // Documents tab: 1) Waive Doc  2) Select all → Change Records → Status = RECEIVED  3) NOT REQUIRED docs one by one.
    // Every step is checked before it commits; the run stops at the first problem.
    async processDocuments(args) {
      requireWrite(args);
      const { waive, received, notRequired, notRequiredValue, statusFieldLabel } = args.rules;
      if (!docs.ap()) throw new Error('Open the "Documents" tab first.');
      if (hasPendingChanges()) throw new Error('This screen has unsaved changes. Save or undo them (or press F5) first.');
      const steps = [];
      const out = { steps, locked: [] };
      const read = () => docs.readAll({ title: F_T, status: F_S });
      const find = (list, t) => list.find(d => norm(d.title) === norm(t));

      return withAlertCapture(async alerts => {
        const said = () => (alerts.length ? `CRM said: "${alerts.join(' | ')}"` : null);
        const stop = async why => { out.__stopped = why; try { out.final = await read(); } catch (_) {} return out; };
        const lockedNote = d => {
          out.locked.push(d.title);
          steps.push(`${d.title}: Status is locked by the CRM (read-only) — left as "${d.status || '—'}"`);
        };

        // One document's Status through its grid cell: click → type → Enter → check BEFORE saving → save →
        // reload → read back. Returns true or a message (after undoing anything unsaved).
        const setDocStatus = async (title, value) => {
          const i = await docs.findRow(title);
          if (i < 0) return `${title}: row not found`;
          const ed = await openCellEditor('Documents', i, 'ITGI_Document', title, 'ITGI_Attachment_Status',
            () => norm(field(docs.ap(), F_T)) === norm(title));
          if (said()) return said();
          if (!ed) return `${title}: could not open its Status box — nothing written`;
          // Some documents (e.g. PSR REPORT, WorkApprovalDocument) have Status locked by the CRM.
          if (ed.readOnly || ed.getAttribute('aria-readonly') === 'true') return { locked: true };
          // Status is a drop-down: typed text selects nothing — pick the value from its list.
          const picked = await pickFromList(ed, value);
          const statusNow = () => norm(field(docs.ap(), F_S));
          if (picked === true && statusNow() !== norm(value)) {
            // Some drop-downs post the choice when the cell is confirmed.
            ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          }
          const tw = Date.now();
          while (picked === true && Date.now() - tw < 3000 && statusNow() !== norm(value) && !alerts.length) await sleep(150);
          const a = docs.ap();
          if (picked !== true) {
            try { if (a.CanInvokeMethod('UndoRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'UndoRecord', null, false); } catch (_) {}
            await sleep(500);
            return `${title}: ${picked} — ${hasPendingChanges() ? 'could NOT undo: press F5 and do not save' : 'nothing saved'}`;
          }
          if (said() || norm(field(a, F_T)) !== norm(title) || norm(field(a, F_S)) !== norm(value)) {
            const why = said() || `before saving, Siebel showed "${field(a, F_S) || ''}" on "${field(a, F_T) || ''}"`;
            try { if (a.CanInvokeMethod('UndoRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'UndoRecord', null, false); } catch (_) {}
            await sleep(500);
            return `${title}: ${why} — ${hasPendingChanges() ? 'could NOT undo: press F5 and do not save' : 'change undone, nothing saved'}`;
          }
          if (a.CanInvokeMethod('WriteRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'WriteRecord', null, false);
          const t0 = Date.now();
          while (Date.now() - t0 < 6000 && hasPendingChanges() && !alerts.length) await sleep(150);
          if (said()) return { conflict: said() };
          // Check on the record itself — no reload needed between documents.
          const a2 = docs.ap();
          if (hasPendingChanges() || norm(field(a2, F_T)) !== norm(title) || norm(field(a2, F_S)) !== norm(value)) {
            return `${title}: after saving, Siebel shows "${field(a2, F_S) || ''}" on "${field(a2, F_T) || ''}"${hasPendingChanges() ? ' (not saved — press F5)' : ''}`;
          }
          return true;
        };

        // Same, but if the CRM reports a conflict (e.g. "modified by another user"), undo, reload the
        // list once and retry that document. A second conflict stops the run.
        const setWithRetry = async (title, value) => {
          let r = await setDocStatus(title, value);
          if (r && r.conflict) {
            steps.push(`${title}: CRM said ${r.conflict} — reloading the list and retrying once`);
            alerts.length = 0;
            try { const a = docs.ap(); if (hasPendingChanges() && a.CanInvokeMethod('UndoRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'UndoRecord', null, false); } catch (_) {}
            await sleep(500);
            if (hasPendingChanges()) return `${title}: could not undo after the conflict — press F5 and check this row`;
            await reloadDocuments();
            r = await setDocStatus(title, value);
            if (r && r.conflict) return `${title}: ${r.conflict} again — press F5 and check this row`;
          }
          return r;
        };

        // 1. Waive Doc — only while still PENDING / empty
        let list = await read();
        const cheque = find(list, waive);
        if (!cheque) steps.push(`${waive}: not on this claim — skipped`);
        else if (norm(cheque.status) && norm(cheque.status) !== 'PENDING') steps.push(`${waive}: already "${cheque.status}" — not waived again`);
        else {
          const i = await docs.findRow(waive);
          if (i < 0 || !(await selectDocRow(i, waive))) return stop(`could not select ${waive} on its own — nothing done`);
          if (said()) return stop(said());
          if (!docs.ap().CanInvokeMethod('StatusChange')) return stop(`"Waive Doc" is not available for ${waive}`);
          docs.ap().GetPModel().ExecuteMethod('InvokeMethod', 'StatusChange', null, false);
          // No tab switch: watch the cheque's own record until its status leaves PENDING.
          const isWaived = () => norm(field(docs.ap(), F_T)) === norm(waive) && !['', 'PENDING'].includes(norm(field(docs.ap(), F_S)));
          const tw = Date.now();
          while (Date.now() - tw < 6000 && !isWaived() && !alerts.length) await sleep(200);
          if (said()) return stop(`${said()} (after Waive Doc)`);
          if (!isWaived()) {
            // Rare: the list did not refresh by itself — reload once to see the real status.
            steps.push(`${waive}: status not refreshed after Waive Doc — reloading the list once`);
            await reloadDocuments();
          }
          list = await read();
          const after = (find(list, waive) || {}).status || '?';
          steps.push(`${waive}: Waive Doc pressed — status now "${after}"`);
          if (['', 'PENDING'].includes(norm(after))) return stop(`${waive}: still "${after}" after Waive Doc`);
        }

        // 2. Select all → Change Records → Status = RECEIVED (only if something still needs it)
        const nr = new Set(notRequired.map(norm));
        const need = list.filter(d => norm(d.title) !== norm(waive) && !nr.has(norm(d.title)) && norm(d.status) !== norm(received));
        if (!need.length) {
          steps.push(`All other documents already ${received} — Change Records not needed`);
        } else if (need.length <= 3) {
          // Only a few: quicker and simpler one by one.
          for (const d of need) {
            const r = await setWithRetry(d.title, received);
            if (r && r.locked) { lockedNote(d); continue; }
            if (r !== true) return stop(r);
            steps.push(`${d.title}: → ${received}`);
          }
        } else {
          // A waived document locks Status; if it is the current row, Change Records doesn't offer "Status".
          // So (like the manual process) first click a document that still needs RECEIVED.
          const anchor = need[0].title;
          const ai = await docs.findRow(anchor);
          if (ai < 0 || !(await selectDocRow(ai, anchor))) return stop(`could not select ${anchor} before Select All — nothing changed`);
          const a = docs.ap();
          if (!a.CanInvokeMethod('SelectAll')) return stop('"Select All" is not available here');
          a.GetPModel().ExecuteMethod('InvokeMethod', 'SelectAll', null, false);
          await sleep(1200);
          const sel = docs.ap().GetPModel().Get('GetRowsSelectedArray') || [];
          if (!sel.length || !sel.every(Boolean)) return stop('Select All did not select every row — nothing changed');
          if (norm(field(docs.ap(), F_T)) === norm(waive)) return stop(`the current row became ${waive} after Select All — nothing changed`);
          if (said()) return stop(said());
          const res = await changeRecords(statusFieldLabel, received, alerts);
          if (res !== true) return stop(res);
          // No tab switch: Siebel refreshes the list after Change Records. If anything is still stale,
          // the per-document checks / conflict retry below catch it.
          await sleep(800);
          await docs.waitRows();
          list = await read();
          const still = need.filter(n => norm((find(list, n.title) || {}).status) !== norm(received));
          steps.push(`Change Records → ${received}: ${need.length - still.length}/${need.length} document(s) updated`);
          // Select All only covers the rows Siebel has loaded; set any left over one by one.
          for (const d of still) {
            const r = await setWithRetry(d.title, received);
            if (r && r.locked) { lockedNote(d); continue; }
            if (r !== true) return stop(r);
            steps.push(`${d.title}: → ${received} (one by one — Change Records had not reached it)`);
          }
        }

        // 3. NOT REQUIRED documents, one by one through their Status cell
        for (const title of notRequired) {
          const d = find(list, title);
          if (!d) { steps.push(`${title}: not on this claim — skipped`); continue; }
          if (norm(d.status) === norm(notRequiredValue)) { steps.push(`${title}: already ${notRequiredValue}`); continue; }
          const r = await setWithRetry(title, notRequiredValue);
          if (r && r.locked) { lockedNote(d); continue; }
          if (r !== true) return stop(r);
          steps.push(`${title}: → ${notRequiredValue}`);
        }

        // Read everything back once at the end (no tab switch).
        out.final = await read();
        return out;
      });
    },

    // form: 'vehicle' | 'header'; values: { fieldName: { value: display value, type, replace? } }.
    // Only empty fields are written — unless `replace` is given: then the field is overwritten only while
    // the CRM still shows exactly that old value (what the panel showed the user).
    // Types into the visible boxes like a user (focus → value → change → blur), checks Siebel took
    // every value BEFORE saving, and undoes everything if anything is off.
    async fillForm(args) {
      requireWrite(args);
      const form = FORMS[args.form];
      if (!applet(form)) throw new Error('That form is not on this screen.');
      if (hasPendingChanges()) throw new Error('This screen has unsaved changes. Save or undo them (or press F5) before filling.');
      await waitForBoxes(form);
      const results = {};
      const expected = {};
      const exact = {};
      const matches = f => exact[f] ? norm(field(applet(form), f)) === norm(expected[f])
        : norm(field(applet(form), f)).startsWith(norm(expected[f]));
      const findBox = async (a, f) => {
        const t0 = Date.now();
        let el = inputFor(a, f);
        while (!el && Date.now() - t0 < 5000) { await sleep(200); el = inputFor(applet(form), f); }
        return el;
      };

      return withAlertCapture(async alerts => {
        const abort = async (f, why) => {
          const undone = await undoForm(form);
          results[f] = 'STOPPED: ' + why;
          results.__stopped = `${why} — ${undone ? 'all changes undone, nothing saved' : 'could NOT undo: press F5 and do not save'}`;
          for (const k of Object.keys(results)) if (results[k] === 'set') results[k] = 'undone';
          return results;
        };

        for (const [f, { value, type, replace }] of Object.entries(args.values)) {
          const a = applet(form);
          const now = String(field(a, f) || '').trim();
          if (now && replace == null) { results[f] = 'kept'; continue; }
          if (now && norm(now) !== norm(replace)) { results[f] = `kept (CRM now shows "${now}", not "${replace}")`; continue; }
          if (now) exact[f] = true;
          let conv;
          try { conv = convert(type, value); } catch (e) { results[f] = 'error: ' + e.message; continue; }
          const el = await findBox(a, f);
          if (!el) { results[f] = 'error: box not found on screen'; continue; }
          if (el.readOnly || el.disabled || el.getAttribute('aria-readonly') === 'true') { results[f] = 'error: box is read-only'; continue; }
          expected[f] = conv.canonical;

          el.focus();
          el.value = conv.ui;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.blur();

          // Pick-lists validate on the server; wait (by the clock) until Siebel holds the value.
          const t0 = Date.now();
          while (Date.now() - t0 < 6000 && !matches(f) && !alerts.length) await sleep(150);
          if (alerts.length) return abort(f, `CRM said: "${alerts.join(' | ')}"`);
          if (!matches(f)) return abort(f, `Siebel did not accept "${conv.ui}" (shows "${field(applet(form), f) || ''}")`);
          results[f] = 'set';
        }

        if (!Object.values(results).includes('set')) return results;
        // Final check of every value, then save once.
        for (const f of Object.keys(expected)) if (results[f] === 'set' && !matches(f)) return abort(f, `value changed before saving (shows "${field(applet(form), f) || ''}")`);
        const a = applet(form);
        if (a.CanInvokeMethod('WriteRecord')) a.GetPModel().ExecuteMethod('InvokeMethod', 'WriteRecord', null, false);
        const t0 = Date.now();
        while (Date.now() - t0 < 6000 && hasPendingChanges() && !alerts.length) await sleep(150);
        if (alerts.length) return abort('(save)', `CRM said on save: "${alerts.join(' | ')}"`);
        for (const [f, st] of Object.entries(results)) {
          if (st !== 'set') continue;
          results[f] = matches(f) ? 'filled' : `not saved (CRM shows "${field(applet(form), f) || ''}")`;
        }
        return results;
      });
    },
  };

  window.addEventListener('message', async ev => {
    const d = ev.data;
    if (ev.source !== window || !d || d.tag !== TAG || d.dir !== 'req') return;
    let res;
    try {
      if (!window.SiebelApp) throw new Error('Siebel is not loaded on this page.');
      const fn = commands[d.cmd];
      if (!fn) throw new Error('Unknown command ' + d.cmd);
      res = { ok: true, value: await fn(d.args || {}) };
    } catch (e) {
      res = { ok: false, error: e.message || String(e) };
    }
    window.postMessage({ tag: TAG, dir: 'res', id: d.id, ...res }, location.origin);
  });
})();
