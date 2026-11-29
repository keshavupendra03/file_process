# Target site structure (captured 2026-11-28)

Platform: **Oracle Siebel CRM Open UI** — `SiebelApp.S_App` is available in the page.
View: `ITGI Claims Appraisal Assessement View with GST`

Automation should use the Siebel Open UI JS API (applet / business component / field names)
instead of CSS selectors — Siebel generates element IDs dynamically.

## Applets on this view

### 1. `ITGI Claims Appraisal Assessement List Applet New with GST` (mode: Edit List)
BC: `ITGI Claims Appraisals Assessement` — one row per part / labour line.
Buttons: Add (+), Delete, Query, Menu.

| UI label | Field name | Type |
|---|---|---|
| Policy Cover | ITGI Policy Cover | Pick |
| Part Name | Part Name | Text |
| Office GSTN | Office GSTN | ComboBox |
| Invoice # | Invoice Num | Text |
| Invoice DT | Invoice date | DatePick |
| HSN # | HSN Stored | Text |
| Assessement Type | Assessement | ComboBox (Replace / Repair …) |
| Part Rate | Part Rate | Text |
| Part Quantity | ITGI Quantity | Text |
| Part Cost | ITGI Part Cost | Text (calc) |
| Material | ITGI Material | ComboBox (Rubber / Metal / Plastic / Paint …) |
| Depreciation Rate % | Depreciation Rate | Calculator |
| Comments | ITGI Comments | Text |
| GST % On Parts | ITGI GST Slab | ComboBox |
| Composite Paint Flag | Composite Paint Flag | ComboBox |
| GST Amount on Parts | ITGI GST Parts | Text (calc) |
| Labor Charges | ITGI Labor Charges | Text |
| GST % On Labor | ITGI GST Slab For Labor | ComboBox |
| SAC # | SAC | Text |
| GST Amount on Labor | ITGI GST Labour | Text (calc) |
| Salvage | ITGI Salvage | Text |
| Salvage Status | Salvage Status | ComboBox |
| Cover Type | Cover Type | ComboBox |
| (rest are calculated totals: Depreciation Amount, Excess, Total Cost, Total GST, P400 …) | | |

### 2. `ITGI Assetment Part Labour Summary with GST` (mode: Edit)
Same BC — avg/min/max part, fitting and paint rates (reference values).

### 3. `ITGI Claims Appraisal Form Applet with GST` (mode: Edit)
BC: `INS Claims Appraisals` — claim header. Key fields:
Id (Job #), ITGI P400 Policy #, ITGI Claims Intimated Registration #, Loss Date,
Appraisal Type (Settlement Type, required), ITGI Report Submission Date (Survey Date, required),
ITGI Comments (Comments/ADR Remarks, required), Invoice Num, Invoice date, Office GSTN,
ITGI Excess, ITGI Imposed Excess, ITGI Voluntary Excess, GST Type, Tax Type,
GST Depreciation Flag (Zero Depreciation), ITGI Final Offer Flag, First/Supplemental (Survey Status),
plus many MVF totals (calculated).

## Document / photo viewer ("View Photos/Doc" button)

- Button: `Appraisal with GST:View Photos/Doc` on the `ITGI Claims Appraisal Form Applet with GST`.
- Click → Siebel calls `window.open(start.swe?SWECmd=…, 'subWind', 'width=1024,…')`.
  The start.swe response then POSTs a form into the window named `subWind`, landing on
  `https://docmwebtop.itgi.co.in/DCTMWebUpload/controller` (separate origin — Documentum).
  - Opening `/controller` directly (no POST data) → "No module registered for source.. null".
  - If the window isn't named `subWind`, the POST opens a second window and the first shows the error.
- Page title: `Claim Documents and Images View :- Claim Number:- <claim> / Job Number:- <job>`
- Layout: one long page, sections headed by `<span class="defaultLabelStyle">NAME</span>`, images inline below.
- Images are plain static files (fetch with cookies → 200, image/jpeg):
  - Documents: `/DCTMWebUpload/documentum/temp/Claim_Actual_Documents/<16-hex-id>.jpg|png|pdf|xlsx`
  - Photos:    `/DCTMWebUpload/documentum/temp/Claim_Actual_Images/<16-hex-id>.jpg`
  - PDFs / Excel shown as an icon (`/DCTMWebUpload/img/icon_pdf.png`, `icon_excel.png`) wrapped in `<a href=… target=_blank>`.

Sections seen on claim 1-9PAQ8DBB (counts = files):

| Section | Files |
|---|---|
| AADHAR CARD | 2 img |
| CUSTOM | 2 img |
| DULY COMPLETE CLAIM FORM | 3 img |
| ESTIMATE FROM GARAGE | 1 pdf |
| ORIGINAL BILLS | 1 pdf |
| OTHERS | 4 img |
| PAN CARD | 1 img |
| SATISFACTION VOUCHER | 1 img |
| VERIFIED DRIVING LICENSE | 2 img |
| VERIFIED REGSTRATION CERTFCATE | 4 img |
| WORKAPPROVALDOCUMENT | 1 xlsx |
| CRASH / REINSPECTION / UNDER REPAIR | 69 photos total (Claim_Actual_Images) |

## Navigation
- Screen tabs: Home, Contacts, Auto Policies, Auto Policy Endorsement, Claims, **Appraisals**, Claims Bill, Payment Voucher
- Appraisals sub-views: Appraisal Home, Appraisals List with ST, Manual List, Appraisal Charts, **Appraisals List with GST**
- Saved queries: Open Appraisals, Approved Job, Awaiting Approval, Closed Appraisals, Withdrawn Job
- Record sub-tabs: AL Appraisal View, Notes, Documents, Questionnaire, Insured Vehicle Detail,
  Recommendations, Claim Detail, Crash Photos, **Final Report with GST**, + dropdown
  (Vehicle Condition, Claim Bill, Maruti PartWise Estimate, Maruti New PartWise Estimate,
  Pre Inspection Documents, Related Claims, IIB History)
