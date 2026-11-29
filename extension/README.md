# ITGI Claim Auto-fill (Chrome extension)

Reads the claim documents (claim form + driving licence) with Google Gemini and fills the
appraisal **Questionnaire** in the IFFCO-Tokio Siebel CRM — after you review every answer.

## Install (once)

1. Chrome → `chrome://extensions` → turn on **Developer mode** (top right).
2. **Load unpacked** → select this folder: `d:\project\file_process\extension`.
3. Click the extension's icon (puzzle piece → pin it) → settings page opens:
   - paste your **Gemini API key** (aistudio.google.com → Get API key),
   - click **Load models** (checks the key), leave Model on **Automatic** (newest Gemini Flash), **Save**.
     If Google retires a model, the extension switches to the newest available one by itself.
4. Reload any open CRM tabs.

After editing any file here, click the ↻ reload icon on the extension card and reload the CRM tab.

## ChatGPT (manual) mode — POC

Settings → **Reading documents with: ChatGPT website**. Then **Read documents** saves the claim-form and
licence images to `Downloads\ITGI-current\` (previous claim's files are deleted first) and shows:
1. **Copy prompt**
2. chatgpt.com → attach (+) → upload → `Downloads\ITGI-current` → **Ctrl+A** → **Enter**
3. **Ctrl+V** the prompt → **Enter**
4. Copy ChatGPT's reply → **Ctrl+V** into the panel box → the review table appears; the files are deleted.

Chrome must save downloads without asking (Settings → Downloads → "Ask where to save each file" OFF).

## Preview mode (default)

The CRM is live. **"Allow writing to CRM" is OFF by default** — the panel shows what it *would*
fill, and the Fill button is disabled. Keep it off while testing.

## Use

1. Open the appraisal → **Questionnaire** or **Vehicle Condition** tab.
2. Click **⚡ Auto-fill** (bottom-right) → **Read documents**.
   The document viewer opens briefly and closes by itself; Gemini reads the claim form and DL (~10–30 s).
   The result is remembered for that job, so the other tab shows instantly ("Re-read documents" forces a new read).
   The document viewer is unavailable before 7 AM.
3. Review the table:
   - **Ready** rows are ticked. **Review** rows (orange ⚠) are unticked — check the warning, fix the value, tick.
   - Rows already answered in the CRM are **kept** — the status shows whether the AI agrees.
   - "What the AI read" shows the raw extraction, including the original Hindi text.
4. **Fill selected into CRM** → each answer is written and then read back to verify.

## ▶ Full auto

From any appraisal tab → **⚡ Auto-fill** → **▶ Full auto** (needs "Allow writing to CRM" on):
1. Header fields are filled.
2. Switches to **Questionnaire**, reads the documents (ChatGPT mode: do the upload/paste step — it continues
   by itself after the paste; if this claim was already read, the saved result is used) and fills it.
3. Switches to **Vehicle Condition** and fills it from the same result.

Only empty fields with a proposed value and no warning are filled; rows with warnings are listed at the end
for you. The run stops completely at the first problem. All the single-step buttons still work as before.

## Documents tab

On **Documents** → **⚡ Auto-fill** → **Check documents** (shows the plan) → **Apply document statuses**:
1. **CANCELLED CHEQUE** → Waive Doc (only while it is still PENDING).
2. Select all → Change Records → **Status = RECEIVED** (skipped if nothing needs it; waived docs are unaffected).
3. CERTIFIED COPY OF FIR, FIRE BRIGADE REPORT IF ANY, REPORT OF METEOROLOGICAL DEPT, ATTESTED / CERTIFIED PERMIT,
   REPORT FROM SEISMOLOGY CENTRE → **NOT REQUIRED** (one by one).
All statuses are read back; anything unexpected is shown in red. This is also step 4 of ▶ Full auto.
Rules: `lib/doc-rules.js`.

## Header fields (ReInspection / Delivery Order / ADR remarks)

From any appraisal tab → **⚡ Auto-fill** → **Header fields**. Shows ReInspection Done = Yes,
ReInspection Date and Delivery Order Date = Invoice Date − 1, Comments/ADR Remarks = SURVEY DONE,
Delivery Order Time = 06:00 PM, next to what the CRM has now. Rules: `lib/header-rules.js`.

## Excel checklist

1. Settings → **Excel checklist template** → upload your checklist .xlsx (once).
2. Open the appraisal's **Claim Detail** tab → **⚡ Auto-fill** → **Prepare Excel**.
   It reads Claim Detail, briefly switches to Insured Vehicle Detail (chassis) and Questionnaire, and comes back.
   If the screen has unsaved changes it stops and asks you to save/undo first (switching tabs would save them).
3. Check/edit the values → **Download Excel**.
   Only the mapped cells change; pictures, shapes, merged cells and formatting stay as in the template.

## Files

| File | What it does |
|---|---|
| `lib/rules.js` | Questionnaire: question → answer rules and fixed values (**edit here** to change answers) |
| `lib/vehicle-condition.js` | Vehicle Condition: field → value rules (**edit here**) |
| `lib/header-rules.js` | Appraisal header: ReInspection / Delivery Order / ADR remarks rules |
| `lib/excel-map.js` | Excel: cell → CRM field mapping (**edit here** to move/add cells) |
| `lib/xlsx-template.js`, `lib/zip.js` | Fill the .xlsx template without touching anything else |
| `lib/rto.js` | RTO code → licensing authority |
| `lib/gemini.js` | Gemini prompts + JSON schemas |
| `lib/config.js` | Default settings, document section names |
| `background.js` | Coordinates a run: waits for documents, calls Gemini, applies rules |
| `content/crm-bridge.js` | Talks to Siebel (read questionnaire, open viewer, fill) — runs in the page |
| `content/crm.js` | The ⚡ button and review panel |
| `content/docs.js` | On the document viewer: finds sections, downloads the needed files |
| `options/` | Settings page |
