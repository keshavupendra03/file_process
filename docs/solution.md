# Solution design — Questionnaire auto-fill (v1)

Scope of v1: fill the **Questionnaire** tab of an appraisal from the claim documents
(Duly Complete Claim Form + Verified Driving Licence), plus fixed values.
The extension fills; **the user reviews and saves**.

## 1. Questionnaire screen (observed)

- Record sub-tab **Questionnaire** → list applet "Questionnaire" (grid `summary="Questionnaire"`).
- Columns: `Mandatory_Flag` (Y/N) · `Question` · `Answer` (editable) · `Hint`.
- 82 questions in total, 20 per page. Answers are stored UPPERCASE.
- "CHOOSE FROM LIST" hints = answer must match a list value exactly.
- Test claim: 1-9PAQ8DBB / job 1-9PATZ1JV is already filled → use as the answer key.

## 2. Flow

1. User opens the appraisal → clicks **Auto-fill** (panel injected by the extension).
2. Extension reads Job # and **Loss Date** from the appraisal header.
3. Opens the document viewer (window name `subWind`), collects file URLs per section.
4. Downloads only: `DULY COMPLETE CLAIM FORM` (all pages), `VERIFIED DRIVING LICENSE` (front+back).
5. AI call per document type → strict JSON (schemas below). Claim-form pages are sent at up to 3000 px /
   JPEG 92% (handwriting); licence images at 1600 px / 85%. The accident description is always given as a
   best reading with doubtful words marked `[?]` — any `[?]` flags the row for review (not auto-filled).
6. Rules engine (plain JS) → answer for every question.
7. Review panel: question · proposed answer · source image · warnings. User can edit.
8. "Fill" → writes answers into the Questionnaire rows. User clicks Save.

## 3. AI extraction schemas

**Claim form**
```json
{ "accident_description_original": "string (as written, Hindi or English)",
  "accident_description_english": "string (simple English, 1–3 sentences)",
  "driver_gender": "MALE | FEMALE | null",
  "driver_name": "string | null",
  "accident_place_original": "string | null", "accident_place_english": "string | null",
  "vehicle_registration": "string | null (Details of Vehicle → Registration No., e.g. MP13CC5137)",
  "confidence": { "accident_description": 0-1, "driver_gender": 0-1, "accident_place": 0-1, "vehicle_registration": 0-1 } }
```

**Driving licence**
```json
{ "dl_number": "string", "holder_name": "string", "dob": "DD-MM-YYYY",
  "validity_non_transport": "DD-MM-YYYY | null", "validity_transport": "DD-MM-YYYY | null",
  "issuing_authority_text": "string | null",
  "confidence": { "dl_number": 0-1, "holder_name": 0-1, "dob": 0-1, "validity": 0-1 } }
```

## 4. Question → answer rules

| # | Question | Rule |
|---|---|---|
| 1 | SLA COMMENTS ON ACCIDENT | Claim form → "how the accident occurred" → simple English (AI), UPPERCASE |
| 2 | DRIVER'S LICENSE CLASS | Fixed `LMV` |
| 3 | DRIVER'S LICENSE TYPE | Fixed `PERMANENT` |
| 4 | DRIVER'S AGE | Completed years between DL DOB and **Loss Date** (hint: "completed age on accident date") |
| 5 | LICENSING AUTHORITY | RTO code from DL number prefix (e.g. `MP13`) → lookup table (e.g. `UJJAIN RTO`) |
| 6 | DRIVER'S DATE OF BIRTH | DL DOB, `DD-MM-YYYY` |
| 7 | DRIVER'S GENDER | Claim form → Details of Driver → gender |
| 8 | DRIVING LICENSE NO. | DL number |
| 9 | DRIVER'S NAME | DL holder name |
| 10 | DRIVER'S RELATION TO INSURED | Leave blank (later) |
| 11 | SLA COMMENTS ON VALIDITY OF DL | `VALID` if validity ≥ reference date (see open Q2) |
| 12 | DRIVING LICENSE VALID UP TO | DL validity, `DD-MM-YYYY` |
| 13 | HAS THE FIR BEEN LODGED | Fixed `NO` |
| 14 | IF YES, WAS THERE A DELAY | Fixed `NO` |
| 15–21 | IF DELAYED THEN WHY? · DATE OF FIR · WHO LODGED · FIR # · WHICH POLICE STATION · UNDER WHAT SECTION · SLA COMMENTS ON FIR | Fixed `NA` |
| 22 | IS VEHICLE AT WORKSHOP | Fixed `YES` |
| 23 | CAUSE OF LOSS | Same as Q1 |
| 24 | DRIVER TYPE - SELF / OTHER DRIVER / PARKED | Leave blank (later) |
| 25 | CLAIM INTIMATED BY OWNER / REPRESENTATIVE | Fixed `REPRESENTATIVE` |
| 26 | REPORTED BY | Fixed `WORKSHOP` |
| 27 | EXPECTED REPAIR TIME | Fixed `5 Days` |
| 28 | SUMMARY | Fixed `NA` |
| 29 | ANY DAMAGE TO TP PROPERTY | Fixed `NO` |
| 30 | WAS ANYONE HURT | Fixed `NO` — **replaces** the CRM default `Y` (`OVERWRITE` in rules.js; only while the row still shows the value the panel saw) |
| 31 | IS THIRD PARTY DAMAGE | Fixed `NO` |
| 32 | SLA COMMENTS ON TP LOSS | Fixed `NA` |

All rules live in one config file (`rules.js`) so fixed values can be changed without touching code.

## 5. Safety checks (shown as warnings, never auto-resolved)

- AI confidence below threshold on any field → highlight for manual check.
- DL expired on the reference date → do not write `VALID`; flag.
- DL name doesn't resemble the driver name on the claim form → flag.
- RTO code not in lookup table → leave blank, flag.
- Age < 18 or > 90 → flag (likely a misread DOB).
- Question already has an answer → show old vs new, default to keep the old one.

## 6. Decisions (2026-11-29)

1. RTO lookup table provided (MP-01 … MP-74) → `extension/lib/rto.js`.
2. DL validity is checked against the **accident (loss) date**. If expired the answer is `INVALID`
   and the row is flagged + unticked (user decides).
3. Non-transport validity is used (LMV); transport date only as a flagged fallback.
4. The Questionnaire has exactly 32 questions — all covered (2 left blank on purpose).
5. Existing answers are **kept**, never overwritten — except questions listed in `OVERWRITE` (rules.js),
   whose CRM default is wrong: currently only WAS ANYONE HURT (default `Y` → `NO`).
6. AI: Google Gemini API key (user's choice of the free tier; can switch to a paid key in settings).

## 7. Vehicle Condition tab

Applet `ITGI Claims Vehicle Condition Form Applet` (BC `INS Claims Insured Property`), single form.
Rules in `extension/lib/vehicle-condition.js`:

| CRM label | Field | Rule |
|---|---|---|
| Mileage/Odometer Reading | Mileage | blank (later) |
| Vehicle Color | Vehicle Color | blank (later) |
| Pre-Accident Condition | Comments | `Good` |
| Particulars of Injuries | ITGI Injury Description | `Na` |
| Place of Accident/Pickup Location | Location Address | Claim form → "Details of incident" → "Exact place where incident occurred", in English (AI) |
| Not Allowed Damages | Damage Description | `Na` |
| ADR | Odometer Reading | auto-filled by CRM — never touched |
| Damage Extent | Damage Extent | `Repairable` |
| Damage Severity | Damage Severity | `Light` |
| Registration # | Intimated Registration # | Claim form → "Details of Vehicle" → Registration No. (AI, cleaned to e.g. `MP13CC5137`). **Replaces** the prefilled value (often wrong) — the only field that overwrites. Written only if the CRM still shows the value the panel showed; warnings (not found / odd format / low confidence / old cached read) leave it for review. Header value shown for comparison. |
| Registration Date / Loss Date / Loss Time | Recovery Date / Loss Date / Loss Time | prefilled — skipped |
| Insurer / Policy # | Insurer / Policy # | blank (later) |

Documents are read once per job and cached for the browser session — both tabs reuse them.

## 7a. Appraisal header (form above every tab)

Applet `ITGI Claims Appraisal Form Applet with GST` (BC `INS Claims Appraisals`). Panel → **Header fields**
(works from any tab, no documents needed). Rules in `extension/lib/header-rules.js`:

| CRM label | Field | Rule | Stored as |
|---|---|---|---|
| Settlement Type | Appraisal Type | `Cashless` | `Cashless` |
| ReInspection Done | Reinspection Status | `Yes` | `Yes` |
| ReInspection Date | Reinspection Date | Invoice Date − 1 day | MM/DD/YYYY |
| Comments/ADR Remarks | ITGI Comments | `SURVEY DONE` | text |
| Delivery Order Date | Delivery Order date | Invoice Date − 1 day | MM/DD/YYYY |
| Delivery Order Time | Delivery Order Time | `06:00 PM` | `18:00:00` |

Source: `Invoice date` on the same form. Writes (when enabled) type dates in the UI locale format
(DD/MM/YYYY) and verify against the stored canonical value.

## 7b. Excel checklist (Claim Detail tab)

Template = the user's checklist workbook (uploaded once in settings). The extension edits only the
mapped cells directly in the sheet XML (`lib/xlsx-template.js` + `lib/zip.js`, no library), so pictures,
shapes, merged cells, styles, the comment and the hidden sheet stay exactly as in the template.
Cached formula results are cleared and Excel recalculates on open (Sheet 2 C5 = 'Sheet 1'!D6).
Unused shared strings are removed so the previous claim's text does not stay inside the file.
Output file name = insured name. Nothing is written to the CRM.

| Cell | Field | Source |
|---|---|---|
| Sheet 1 B6 | Date of Loss | Claim Detail → Loss Date (real Excel date) |
| Sheet 1 D6 | Claim No | Claim Detail → P400 Claim # |
| Sheet 1 B7 | Insured Name | Claim Detail → Insured Name |
| Sheet 1 D7 | Vehicle No | Claim Detail → Registration # |
| Sheet 1 B8 | Policy No | Claim Detail → P400 Policy # |
| Sheet 1 D8 | Contract Period | Policy Inception Date → "DD/MM/YYYY - DD/MM/YYYY" (start + `CONTRACT_YEARS` − 1 day; 1 year, confirmed by user) |
| Sheet 1 B14 | Location of Loss | Vehicle Condition → Place of Accident/Pickup Location (uppercased; AI place as flagged fallback) |
| Sheet 1 B10 | Make | Claim Detail → Make (user's list said B9; the Make row is 10) |
| Sheet 1 D10 | Date of Intimation | Claim Detail → Reported Date |
| Sheet 1 B13 | Time of Loss | Claim Detail → Loss Time |
| Sheet 1 B15 | Driver Name | Questionnaire → DRIVER'S NAME |
| Sheet 1 B18 | Description of Loss | Questionnaire → SLA COMMENTS ON ACCIDENT |
| Sheet 1 B25 | Date of Receive Premium | Claim Detail → Policy Inception Date |
| Sheet 1 B26 | Actual Vehicle No | Claim Detail → Registration # |
| Sheet 1 B27 | How was vehicle confirmed | "VERIFY BY CHASSIS NO. " + **Insured Vehicle Detail** → Chassis # (applet `ITGI INS Claims Insured Vehicle Form Applet`, field `ITGI Chassis Number`; Claim Detail's Chassis # can be a placeholder like 123456) |
| Sheet 1 B30 | DL Validity Period | Questionnaire → DRIVING LICENSE VALID UP TO |
| Sheet 2 E5 | Garage Name | Claim Detail → Facility |
| Sheet 2 J18 | Parts Amount (Fixed) | Header → Taxable Goods + Total Tax On Goods (number) |
| Sheet 2 J19 | Labour Amount (Fixed) | Header → Taxable Service + Total Tax On Services (number) |
| Sheet 2 J22 | Liability on Repair Basis (Fixed) | Header → Claim Bill Passed (number) |

"Prepare Excel" reads Claim Detail, then switches (read-only) to Insured Vehicle Detail and
Questionnaire, reads them, and returns to Claim Detail. Before every tab switch it checks Siebel for
unsaved changes (`HasPendingCommit` / `IsCommitPending` / `IsInsertPending`) and stops if there are any,
because leaving a Siebel view auto-saves pending edits.

## 8. Development safety rule

**The CRM is live. During development nothing is entered or saved in it.**
- Extension setting "Allow writing to CRM" is OFF by default → panel is preview-only; the bridge's
  fill commands refuse to run without it.
- Exploration through Claude in Chrome is read-only (field reads, tab/page navigation only).
- The document viewer is unavailable before 7 AM — no workaround is attempted.

## 9. Siebel details found

- Questionnaire applet name: `ITGI Claims Coverage Generic Detail List Applet` (misleading name),
  BC `ITGI Claims Coverages Generic Detail`, fields `ITGI Question`, `ITGI Answer`, `ITGI Hint`,
  `ITGI Mandatory Flag`. 20 rows per page; `GotoNextSet` pages overlap (rows 13–32 on page 2).
- Loss Date from `ITGI Claims Appraisal Form Applet with GST` BC field `Loss Date`,
  canonical format **MM/DD/YYYY** (UI shows DD/MM/YYYY).
