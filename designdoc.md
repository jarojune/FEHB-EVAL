# Design Document: 2027 FEHB Offline Cost Comparison Application

**Document version:** 1.1
**Date:** December 3, 2026
**Status:** Accepted design; initial version in development
**Intended output:** A self-contained, offline HTML application for comparing 2027 Federal Employees Health Benefits (FEHB) plan costs, structured so it can later be served as a static hosted site without changing the calculation code.

### Revision history

| Version | Date | Changes |
|---|---|---|
| 1.0 | 2026-12-03 | First draft. |
| 1.1 | 2026-12-03 | Incorporated the data-validated review (`designdoc-review.md`) and the author's answers to its open questions (§1.1). Main changes: service-area ZIP handling and FIPS repair; drug categories instead of tier numbers; deductible defaults by plan type; HSA vs. HRA treatment; scenario range and sensitivity output; Medicare coordination deferred; source layout ready for hosting; real data counts; updated phases. |

---

## 1. Executive Summary

This document defines the design for a single-file, offline HTML application that helps a federal employee compare 2027 FEHB plan options by **estimated total annual cost to the employee**: the employee share of premiums, plus modeled out-of-pocket costs, minus any plan-funded account contribution.

The application combines four public-use FEHB workbooks:

1. `2027-fehb-plan-benefits_12022026.xlsx`
2. `2027-fehb-plan-key_10152026.xlsx`
3. `2027-fehb-rates_092926.xlsx`
4. `2027-fehb-service-area_10092026.xlsx`

The application will:

- Determine which plan options are available at the user's location, asking for a ZIP code only when it changes the answer.
- Select the correct enrollment code, rate category and premium frequency, and annualize the employee premium.
- Estimate in-network medical and prescription cost sharing from a household utilization scenario.
- Apply deductibles, copays, coinsurance, out-of-pocket maximums and plan-funded HSA/HRA contributions to the extent the source data supports.
- Show a light-year / your-scenario / heavy-year view, a ±50 % allowed-charge sensitivity range, and the worst case for every plan.
- Display uncertainty and unresolved benefit language instead of presenting unsupported precision.
- Operate without internet connectivity, external libraries, telemetry or remote resources.

The application is a comparison aid. It does not make official eligibility, coverage, enrollment, provider-network or claim-adjudication determinations.

### 1.1 Decisions (answers to review questions)

| Question | Decision | Design consequence |
|---|---|---|
| Primary user | **Active employees** | Default rate category is `NP Active`; Medicare coordination is deferred to a later phase (§12.8). Other rate categories remain selectable because the data supports them at no extra cost. |
| Whose cost | **Employee cost only** | The government share is not shown in results. It is retained in neither the runtime data nor the exports. |
| Third-party allowed-charge tables | **Allowed** | Default allowed charges and drug costs come from cited published averages (KFF, HCCI, Maine Bureau of Insurance), adjusted to 2025 dollars. Values without a source are marked as the author's estimates. Each default's basis is shown in the UI and in the methodology, §8. |
| Plan years | **One year at a time** | The build takes a `--year` argument and a per-year config, but the runtime holds a single plan year. Imported scenarios from a different year are rejected. |

### 1.2 Out of scope

- Postal Service Health Benefits (PSHB) plans. Postal employees and annuitants enroll there; the `NP Active` rate category means "non-Postal".
- FEDVIP dental and vision, FSAFEDS, and tax effects of premium conversion or HSA contributions.
- Out-of-network cost estimation (benefit text is still displayed). See §12.11.
- Medicare coordination in the initial release (deferred, §12.8).

---

## 2. Problem Statement

FEHB plan comparisons require combining information that is distributed across plan identity, premium, benefit and geographic service-area datasets. Premium alone is not sufficient to compare plans. A lower-premium plan may have a higher deductible, higher coinsurance, a narrower service area or less favorable prescription coverage. Conversely, a higher-premium plan may reduce expected cost in a high-utilization year.

The program therefore compares plans using several cost perspectives:

- Annual employee premiums.
- Estimated annual medical and prescription cost sharing for the user's scenario.
- The same estimate for an illustrative light year and heavy year.
- Sensitivity of the estimate to the allowed-charge assumptions.
- Plan-funded HSA or HRA contributions.
- Worst-case exposure (premium plus out-of-pocket maximum).
- Confidence in the estimate.

Benefit fields contain semi-structured text such as `$35 Copayment`, `20% Coinsurance`, `Member Pays All Charges`, drug tiers such as `Preferred Generic - $10 Copayment`, and free-text conditions in companion "Additional Details" fields. The system retains the original language, parses only recognized patterns, and identifies assumptions and unresolved terms.

---

## 3. Goals

### 3.1 Primary goals

1. Provide a transparent comparison of estimated annual cost to the employee, including premiums.
2. Filter out plans that do not serve the user's location, including partial-county service areas.
3. Support Self, Self Plus One and Self & Family enrollment.
4. Support all rate categories and payment frequencies in the rates workbook, defaulting to active non-Postal employees.
5. Model common medical services and prescription drug categories.
6. Show estimated cost, its sensitivity to assumptions, and worst-case exposure.
7. Preserve and display the source benefit language used in each calculation.
8. Operate as a standalone HTML file with no network dependency.
9. Avoid collecting personally identifiable or protected health information.
10. Make the data transformation and calculation rules reproducible and testable.
11. Keep the source layout ready for static hosting (§7.3).

### 3.2 Secondary goals

- Side-by-side comparison of selected plans.
- Export results to CSV or JSON.
- Print a concise comparison report.
- Share a scenario as a link whose data never leaves the browser (URL fragment).
- Save a scenario locally only when the user explicitly asks.
- Editable cost assumptions and user overrides for complex benefit terms.

---

## 4. Non-Goals

The initial application will not:

- Perform FEHB enrollment or determine official eligibility.
- Verify whether a specific physician, hospital, pharmacy or drug is covered.
- Retrieve provider directories, formularies, negotiated prices or claims data.
- Predict claim adjudication or model balance billing (it is flagged, not priced).
- Calculate tax effects.
- Show the government share of premiums.
- Model Medicare coordination (deferred) or out-of-network costs.
- Compare plan years.
- Request names, birth dates, diagnoses, medical record numbers, provider names or free-text health histories.
- Replace plan brochures, carrier guidance or official FEHB resources.

---

## 5. Source Data Assessment

Every count below was checked against the 2027 workbooks with all columns read as text.

### 5.1 Plan benefits workbook

**File:** `2027-fehb-plan-benefits_12022026.xlsx` — 236 records, 171 columns: 118 plan options × (in-network, out-of-network).

Relevant fields: plan code and option name; brochure; plan option type (Traditional 100, CDHP 9, HDHP 9 options); deductibles, account type and contribution, net deductible, medical OOP maximum and prescription OOP maximum by enrollment type; drug Tiers 0–6; mail order; Medicare columns (deferred); about 40 medical service columns, most with an "Additional Details" companion; and coverage-only items (infertility, ABA, hearing aids, dental, vision, chronic-disease programs and others).

Findings that shape the design:

- **Drug tier numbers are not consistent between plans.** `Tier 3` is "Preferred Brand" in some plans and "Non-Preferred Drugs" or "Non-Preferred Brand" in others. Each tier value combines a label and a cost share (`Preferred Generic - $10 Copayment`). The nine labels in the 2027 data are mapped to five drug categories (§9.4).
- **"None", "Not applicable", blank and `$0` must be kept apart.** In-network Self deductible: 80 options have an amount (including `$0`); 38 say "None" or "Not applicable" (no deductible). The literal word "None" is read as a missing value by pandas' default NA handling, so the pipeline reads cells with `openpyxl` as plain text. The data model keeps a status for each field (§8.2).
- **Prescription OOP maximum** is blank for most records, meaning it is included in the medical maximum. Where a value is present it usually equals the medical maximum; in a few plans it differs, sometimes with text such as "copays apply to the Medical Deductible Out of Pocket". The relationship is inferred and flagged (§12.6).
- **Account contributions:** 8 options have an HRA and 8 an HSA. Plan `KX` HDHP lists $42.43 / $102.45 / $113.77, far below other plans. The source's own net deductible ($2,000 − $42.43 = $1,957.57) treats it as annual, so the value is used as given but flagged for verification against the brochure.
- **"Member Pays All Charges"** appears mostly in out-of-network records of HMO and EPO plans, which have no out-of-network benefit. In-network it means the service is not covered (for example chiropractic in 13 options).
- **Balance billing** is signalled by additional-details text such as "…and any difference between our allowance and the billed amount".

### 5.2 Plan key workbook

**File:** `2027-fehb-plan-key_10152026.xlsx` — 354 records, 16 columns: 118 plan options across 82 plan codes, three enrollment types each. Network types (per option): HMO 75, PPO 30, HMO/POS 11, EPO 2.

This workbook is the authoritative source for plan identity, the full enrollment code (always 3 characters, for example `EP1`), network type and reference URLs.

### 5.3 Rates workbook

**File:** `2027-fehb-rates_092926.xlsx` — 6,018 records.

- `Enrollment Code` is **always a single character `1`–`6`**. `Plan Code + suffix` always matches exactly one plan-key enrollment code. Plan codes with two options use 1–3 for one and 4–6 for the other. The build fails if this stops being true.
- `Biweekly/Monthly` holds the frequency: exactly `Biweekly`, `Every Four weeks`, `Semi-Monthly` or `Monthly`.
- Rate types: `NP Active` (non-Postal active employees), `Annuitant` (monthly only), `FDIC`, `Former Spouse Enrollee`, `Temporary Continuation of Coverage (TCC)`. `Government Pays` is empty for every Former Spouse and TCC row, which is expected (the enrollee pays the full premium).
- `Plan Code Option Type` has trailing spaces and plan-specific labels (`"High Option "`, `"Basic  "`). It is **not** used for joins.
- Biweekly and every-four-weeks figures annualize to the same totals. The application annualizes the user's selected frequency and shows both the per-period and annual amounts.

### 5.4 Service area workbook

**File:** `2027-fehb-service-area_10092026.xlsx` — 9,822 records covering the same 118 options and 56 state/territory codes.

- **ZIP codes appear only on partial-county rows** (`Countywide = N`, 148 rows), as a comma-separated list in one cell. The build splits these lists.
- **1,151 county FIPS codes have lost their leading zero** (for example Kern County, CA is stored as `6029`). The build zero-pads to five digits and checks that the state prefix is consistent.
- `Statewide` is a single space on the 17 nationwide rows; `Countywide` is blank on 209 statewide/nationwide rows. All flags are trimmed and read as Y / N / blank.
- **Two options list the same county as both countywide and partial** (`2G` Standard in Fairfax County, VA; `FL` Prosper in county 06059). Countywide coverage includes partial coverage, so countywide takes precedence; each case is reported as a validation warning.
- The file lists only counties in which some plan restricts by county. A county served only by statewide or nationwide plans never appears. The UI therefore offers "My county isn't listed", which correctly yields only statewide and nationwide plans. No external county list is needed.
- The service-area `Enrollment Code` field (`132` / `465`) does not match FEHB enrollment codes and is ignored.

---

## 6. Data Relationships

### 6.1 Canonical plan-option identifier

```text
planOptionId = uppercase(trim(planCode)) + "::" + lowercase(optionName) with every non-alphanumeric character removed
```

Example: `EP::aetnahealthfundcdhp`. This key joins plan key, benefits and service area without exceptions in the 2027 data. The rates workbook joins by enrollment code instead (§6.2), because its option-type column does not normalize to the same keys.

### 6.2 Enrollment identifier

```text
fullEnrollmentCode = planCode + rateEnrollmentSuffix      (suffix is always 1–6)
```

The reconstructed value must match exactly one plan-key enrollment record whose enrollment type equals the rate row's enrollment type.

### 6.3 Expected cardinality (2027)

| Relationship | Count |
|---|---:|
| Plan codes | 82 |
| Plan options | 118 |
| Benefits records per option | 2 (in, out) |
| Enrollment records per option | 3 |
| Rates per enrollment code, rate category and frequency | exactly 1 |
| Service-area records per option | ≥ 1 |

Counts live in a per-year config (`pipeline/config/<year>.json`). A count mismatch is a warning; a broken join is an error that stops the build.

---

## 7. Proposed System Architecture

### 7.1 Build-time data pipeline (Python)

`pipeline/build_data.py` (requires only `openpyxl`):

1. Locates the year's four workbooks by filename pattern from the year config.
2. Validates required columns.
3. Reads every value as a trimmed string; preserves identifiers as text.
4. Builds plan options from the plan key; attaches enrollment codes.
5. Reconstructs and validates full enrollment codes for rates; rejects duplicates.
6. Parses dollar fields into `{value, status, raw}`.
7. Parses benefit terms and drug tiers (`pipeline/benefit_parser.py`), retaining raw text.
8. Aggregates service-area rows per option: nationwide flag, statewide states, countywide FIPS list, partial-county ZIP lists; zero-pads FIPS; resolves countywide/partial conflicts.
9. Writes `generated/fehb-<year>.json`, interning identical benefit terms into a shared table to keep the file small.
10. Writes `reports/data-validation-report.json` and `reports/parser-exceptions.csv`.

### 7.2 Runtime application

- One HTML file with embedded CSS, vanilla JavaScript and JSON data.
- No external images, fonts, scripts, style sheets or network calls.
- Filtering, calculation, sorting, display, printing and export run in the browser.

### 7.3 Source layout and hosting readiness

| Path | Role |
|---|---|
| `src/engine.js` | Pure calculation functions: no DOM, no storage, no network. Runs in the browser and in Node tests. |
| `src/assumptions.js` | Service catalog, default allowed charges, drug costs, presets. |
| `src/app.js` | User interface (DOM, events, export, import, storage). |
| `src/template.html`, `src/styles.css` | Page shell and styles. |
| `build.py` | Runs the pipeline, then inlines CSS, JS and data into `dist/fehb-<year>-cost-comparator.html`. Computes a hash-based Content Security Policy and enforces a size budget. |

For hosting, the same sources can be served as static files (data as a separate JSON fetch, CSP as a response header) with no change to `engine.js`. The golden tests run against `engine.js` in Node, so the tested code is the shipped code.

### 7.4 Size

The normalized 2027 data is about 1.6 MB uncompressed (about 160 KB gzipped); the single HTML file is about 1.65 MB. The build fails above 3 MB.

---

## 8. Runtime Data Model

### 8.1 Plan option

```javascript
{
  id: "EP::aetnahealthfundcdhp",
  planCode: "EP",
  optionName: "Aetna HealthFund CDHP",
  carrierName: "Aetna HealthFund CDHP and Aetna Value Plan",
  planName: "Aetna Healthfund CDHP and Aetna Value Plan",
  brochureNumber: "RI 73-879",
  networkType: "PPO",
  optionType: "CDHP",
  phone: "888-238-6240",
  links: { carrier, sbc, providerDirectory, formulary },
  enrollments: {
    "Self": { code: "EP1", rates: { "NP Active": { "Biweekly": <employee share>, "Monthly": <employee share>, ... }, ... } },
    "Self Plus One": { ... }, "Self & Family": { ... }
  },
  benefits: { in: BenefitSet, out: BenefitSet },
  serviceArea: { nationwide: false, states: ["CT"], counties: ["25001"], partial: { "36089": ["12922", "..."] }, records: 132 }
}
```

### 8.2 Benefit set

```javascript
{
  accountType: "Health Reimbursement Arrangement",       // "" when none
  financial: {
    "Self": {
      deductible:    { value: 1000, status: "amount", raw: "$1,000" },   // status: amount | na ("Not applicable"/"None") | missing | unparsed
      oopMax:        { ... }, rxOopMax: { ... },
      rxOopMode: "combined",               // combined | separate (inferred or reviewed, §12.6)
      rxOopConfidence: "high", rxOopDetails: "",
      accountAmount: { ... }, netDeductible: { ... },
      accountFlag: "..."                   // present only when flagged for review
    }, ...
  },
  services: { primaryCare: { visit: <termRef> }, outpatientSurgery: { facility: <termRef>, surgeon: <termRef> }, ... },
  rx: { generic: { tier: 1, label: "Preferred Generic", term: <termRef> }, ... },
  rxTiers: ["$0 preventive drugs and vaccines - $0 Copayment", ...],   // raw, for display
  mailOrder: "Yes",
  info: { "Hearing Aids (external)": ["$0 Copayment", "details"], ... }  // display only
}
```

`<termRef>` is an index into the top-level `terms` table.

### 8.3 Benefit term

```javascript
{
  raw: "$200 Copayment",
  details: "Per day, up to $1,000 per admission",
  type: "copay",              // copay | coinsurance | nothing | all | not_applicable | unresolved
  amount: 200, rate: null,
  perDay: true, capPerAdmission: 1000,
  deductible: "unspecified",  // applies | waived | unspecified
  balanceBilling: false,
  confidence: "medium",       // high | low | unresolved
  notes: ["..."]
}
```

Fields at their default value are omitted in the embedded data and restored by the engine.

---

## 9. Benefit Parsing Design

### 9.1 Value types

| Source text | Type |
|---|---|
| `$35 Copayment`, `$75` | `copay` |
| `20% Coinsurance`, `20%` | `coinsurance` |
| `Member Pays Nothing` | `nothing` |
| `Member Pays All Charges` | `all` (in-network: not covered) |
| `Not applicable` | `not_applicable` |
| blank or unrecognized | `unresolved` |

### 9.2 Additional-details qualifiers

| Qualifier | Example | Effect |
|---|---|---|
| Deductible waived | "no deductible", "deductible does not apply" | `deductible: waived` (checked first) |
| Deductible applies | "after deductible", "Deductible applies", "$1,750/$3,500 Calendar Year Deductible" | `deductible: applies` |
| Per-day copay with cap | "Per day, up to $3500 per admission" | `perDay`, `capPerAdmission` |
| Balance billing | "difference between our allowance and the billed amount" | `balanceBilling` flag and note |
| Waived if admitted | ER copay | note; assumes no admission |
| Visit limits | "20 visits per calendar year" | enforced per person per year; per-condition or time-based limits noted only (methodology §3.1) |
| Descriptive only | "of our Plan allowance", "per visit", "prior approval" | no effect |
| Anything else | "for the 11th and subsequent visits", "nothing from infancy through age 4" | confidence `low`, note "not fully modeled" |

### 9.3 Confidence

- **High:** a recognized value with no details, or with only recognized qualifiers.
- **Low:** recognized value with unrecognized conditions, a copay-then-coinsurance pattern the parser can't read, or a facility deductible other than an annual hospital deductible. Visit thresholds ("first N visits free", "11th and subsequent visits"), copay plus coinsurance and annual hospital deductibles are modeled (methodology §3.1).
- **Unresolved:** no usable value. Never converted to a number.

In 2027 data the parser leaves 4 in-network terms unresolved and marks 361 in-network terms low confidence; every one is listed in `reports/parser-exceptions.csv`.

### 9.4 Drug categories

| Category | Tier labels (in order of preference) |
|---|---|
| Preventive | `$0 preventive drugs and vaccines` |
| Generic | `Preferred Generic`, `Generic` |
| Preferred brand | `Preferred Brand` |
| Non-preferred | `Non-Preferred Brand`, `Non-Preferred Drugs` |
| Specialty | `Preferred Specialty Tier`, `Specialty Tier`, `Injectable Drugs` |

For each category the most preferred label with a usable cost share is used; any other tier in the same category is noted. A label with no mapping is a build error.

---

## 10. User Inputs

### 10.1 Circumstances

- State or territory.
- County, or "My county isn't listed".
- ZIP code — shown and requested **only** when some plan covers only part of the chosen county.
- Enrollment type.
- Rate category (default: active non-Postal employee).
- Premium frequency (filtered to those available for the rate category).

### 10.2 Utilization (household totals per year)

Preventive visit, primary care, specialist, urgent care, ER visit, lab test, X-ray or ultrasound, CT/MRI/PET, physical / occupational / speech therapy, chiropractic, mental-health visit, mental-health inpatient stay, outpatient surgery, hospital admission with surgery, childbirth, durable medical equipment; prescriptions as fills per year in each drug category.

For Self Plus One and Self & Family, an optional "Split use by person" switch replaces each count with Person 1, Person 2 and (Self & Family) everyone else together. No names or other identifying details are collected. Per-person deductibles, out-of-pocket maximums and visit limits then apply to each person (methodology §3.2).

Composite services split their allowed charge across source columns: outpatient surgery 70 % facility / 30 % surgeon; hospital admission 80 % facility / 20 % surgeon; childbirth 60 % facility / 40 % professional.

### 10.3 Presets

Light, typical and heavy years are defined for one person and scaled by 1 / 2 / 3 for Self / Self Plus One / Self & Family, except ER visits, surgeries, admissions and births. Presets are labeled as illustrations, not predictions.

### 10.4 Cost assumptions

Each service has an editable allowed charge; stays have editable days; each drug category has an editable cost per fill. Defaults are versioned (`ASSUMPTIONS_VERSION`) and labeled with their source. Third-party sources are permitted; the selected source must be cited in the methodology and in the UI.

---

## 11. Plan Availability Logic

```text
available = nationwide
         OR (state matches AND statewide)
         OR (county matches AND countywide)
         OR (county matches AND partial AND ZIP in that county's ZIP list)

maybe     = county matches AND partial AND no ZIP entered
```

"Maybe" plans are shown with a "May be available" tag and counted separately. Every plan shows its reason: nationwide, statewide in a state, in the selected county, or for the entered ZIP code.

---

## 12. Cost Calculation Model

All amounts are in-network, for the selected enrollment type, and rounded to cents per line.

### 12.1 Annual premium

```text
annualPremium = employeePremiumPerPeriod × periodsPerYear
```

| Frequency | Periods per year |
|---|---:|
| Biweekly | 26 |
| Every Four weeks | 13 |
| Semi-Monthly | 24 |
| Monthly | 12 |

### 12.2 Processing order and precedence

Services are processed in the fixed catalog order (preventive, primary care, … DME), then drug categories. For each unit of each component:

```text
charge = allowedCharge × componentShare × chargeFactor
if term.type == nothing:        cost = 0
if term.type == all:            cost = charge          (not covered; does not count toward OOP)
if term.type in (unresolved, not_applicable):  excluded; listed as unresolved
otherwise:
    dedPart  = deductibleApplies ? min(charge, deductibleRemaining) : 0
    rest     = charge − dedPart
    copay:        cost = dedPart + min(copay × (perDay ? days : 1) capped at capPerAdmission, rest)
    coinsurance:  cost = dedPart + rate × rest
    cost = min(cost, oopRemaining)        (medical or separate Rx OOP, §12.6)
```

### 12.3 Deductible applicability

1. Source says it applies → applies. Source says waived → does not apply.
2. Preventive care and preventive drugs → does not apply.
3. HDHP or CDHP → applies to all other care, including drugs.
4. Traditional plan, drug → does not apply.
5. Traditional plan, coinsurance → applies.
6. Traditional plan, copay → does not apply.

Rules 2–6 are assumptions and are listed in the plan's breakdown.

### 12.4 Deductible amount

For Self Plus One and Self & Family, the enrollment-type deductible and out-of-pocket maximum are family amounts. Unless a reviewed brochure entry says otherwise, each is embedded: no one person pays more than the Self Only amount (methodology §3.2). With household counts, use is assumed to be spread evenly. "None" and "Not applicable" mean no deductible; a blank deductible is treated as none and listed as an assumption.

### 12.5 Member pays all charges

In-network, the full allowed charge is charged, outside the OOP maximum, and the service is listed as "treated as not covered". Balance billing is not added.

### 12.6 Out-of-pocket maximum

- No in-network OOP maximum → spending is not capped, and the worst case is "Not bounded by available data".
- Prescription maximum blank, or equal to the medical maximum, or described as combined/included → **combined**.
- Prescription maximum different from the medical maximum with no combining language → **separate** accumulator, flagged low confidence.
- A reviewed brochure rule (`rxOopModes` in the overrides file) replaces either inference.

### 12.7 Plan accounts

```text
hsaCredit = full annual HSA contribution          (member-owned, carries over)
hraCredit = min(HRA contribution, modeled spending) (can only reimburse covered costs)
```

Net deductible values are displayed but never subtracted in addition to the account.

### 12.8 Medicare coordination (deferred)

The benefits workbook has a separate column set for Medicare-primary members (Parts A & B, Part C, PDP/MAPD reimbursements, deductible waivers and Part B reimbursement requirements). Because the primary users are active employees, this is deferred. When implemented it must switch the benefit column set rather than add a reimbursement line, and optionally include the member's own Part B premium.

### 12.9 Net estimated annual cost

```text
netEstimate = annualPremium + medicalCost + rxCost − hsaCredit − hraCredit
```

### 12.10 Worst case

```text
worstCase = annualPremium + medicalOOP + (separate ? rxOOP : 0) − hsaCredit − min(hraContribution, OOP total)
```

### 12.11 Out-of-network

Out-of-network benefit text is shown in the plan detail view. Estimating out-of-network costs is deferred: for HMO/EPO plans the source usually indicates no out-of-network coverage, and for PPO/POS plans the estimate depends heavily on balance billing.

---

## 13. Comparison and Ranking

For every available plan the application computes:

- **Net estimate** for the user's scenario (default sort).
- **Range** with all allowed charges at 50 % and 150 %, plus the plan's rank at each — "Rank steady" or "Rank #a–#b".
- **Light year** and **heavy year** totals using the presets.
- **Worst case.**

Sorting is available on every column. Each row shows a confidence group:

| Group | Rule |
|---|---|
| Higher confidence | No unresolved or low-confidence terms used. |
| Relies on assumptions | At least one low-confidence term or flag used. |
| Insufficient data to rank | At least one unresolved term used (its cost is excluded). |

Insufficient plans are not ranked: they are listed after the ranked plans when sorting by a cost column, their totals show as "$X+" with "Not ranked", and a warning above the table names the missing benefits. Rows can be filtered by network type and plan type, and insufficient plans can be hidden.

---

## 14. User Interface Design

A single page with three numbered steps (screens collapsed into sections, which works better for printing and for screen readers), plus a notice that must be acknowledged before results appear.

1. **Your circumstances** — §10.1; shows the number of available and "maybe" plans.
2. **Expected healthcare use** — presets, service and drug tables with editable counts and cost assumptions, and "Restore default cost assumptions".
3. **Results** — sortable table, filters, export (CSV, JSON), print, copy shareable link, and side-by-side comparison of ticked plans.

**Plan detail dialog:** identity and enrollment code; availability reason; cost breakdown (premium + each service line with units, allowed charge, amount applied to the deductible and member cost, minus account = total); deductible, OOP and account facts; unresolved, low-confidence and assumption lists; in- and out-of-network benefit language; drug tiers as listed; coverage-only benefits; references (need internet).

**Save or load a scenario:** import a scenario file; save, load or clear on this device.

---

## 15. Offline and Privacy Design

- No network requests, remote resources, analytics, telemetry or cookies.
- No names or identifying information; no diagnoses or free-text narratives.
- Scenario data stays in memory by default; `localStorage` is used only after "Save on this device"; "Clear locally saved data" removes it.
- Share links put the scenario in the URL fragment (`#s=…`). Browsers never send the fragment to a server, so this stays private when hosted.
- Content Security Policy: `default-src 'none'`, scripts and styles allowed only by SHA-256 hash, `connect-src 'none'`, `form-action 'none'`, `base-uri 'none'`. When hosted, the same policy moves to a response header.
- All source strings are rendered with `textContent`.

---

## 16. Accessibility and Usability

Target WCAG 2.2 AA and Section 508:

- Semantic headings, landmarks and a skip link.
- Explicit labels for every control; numeric inputs flag invalid values with `aria-invalid`.
- Sort buttons in table headers with `aria-sort`; a polite live region announces sorting, presets and exports.
- Visible focus indicators; color never carries meaning alone (confidence groups also have text).
- Light and dark color schemes.
- Layout works at phone width with no horizontal page scroll; wide tables scroll inside their own region.
- Print produces a structured report instead of the screen: header with data, methodology, engine and assumption versions; the scenario (location, enrollment, use counts, fills); the results summary table; the side-by-side table when 2+ plans are ticked; a cost breakdown, limits and assumptions for each ticked plan (up to 10) or else the 3 lowest-cost ranked plans; and definitions with source files. It is built on `beforeprint`, so browser File > Print gives the same report.

---

## 17. Validation and Testing

### 17.1 Build-time data checks

Required files and columns; identifiers read as text; FIPS zero-padded and state prefix consistent; ZIP lists split and validated; expected counts (warnings); every option has three enrollment types, in- and out-of-network benefits and at least one service-area record; every rate joins to exactly one enrollment code with matching type; no duplicate rate keys; every drug tier label maps to a category; countywide/partial conflicts reported; unusually low account contributions flagged; all unparsed and low-confidence terms written to the exception report.

### 17.2 Parser unit tests (`tests/test_parser.py`)

Copay, coinsurance, bare `$N` and `N%`, nothing / all / not applicable, unresolved, deductible applies vs. waived precedence, per-day with cap, balance billing, low-confidence conditions, raw text retention, money-field statuses, tier label splitting, category mapping by label rather than tier number, preferred-generic preference, unmapped labels.

### 17.3 Engine unit tests (`tests/engine.test.mjs`)

Premium annualization, copay, coinsurance with deductible, explicit waiver, HDHP copay after deductible, preventive exemption, not-covered services outside the OOP maximum, OOP cap, separate Rx OOP, unbounded worst case, HSA vs. HRA, unresolved exclusion and grouping, per-day cap, rounding, preset scaling.

### 17.4 Golden tests

`tests/test-scenarios.json` holds premiums read directly from the workbooks (independent of the pipeline), availability cases (nationwide, countywide/partial conflict, partial county without ZIP, zero-padded FIPS with ZIP in and out of list, unlisted county), and data counts. A further test confirms for every plan that the breakdown reproduces the displayed total and that covered spending never exceeds a combined OOP maximum.

### 17.5 Browser smoke test (`tests/smoke.mjs`)

Opens the built file from `file://` in Chromium and checks: no console errors or CSP violations, no network requests, eligibility status, results, detail dialog, side-by-side comparison, share-link round trip, CSV download, and no horizontal scroll at phone width.

### 17.6 Continuous integration

`.github/workflows/ci.yml` runs `scripts/ci-check.sh` on every push and pull request. The script rebuilds from the workbooks and fails if the committed `dist/`, `generated/` or `reports/` files differ from the rebuild. The build date comes from `FEHB_BUILD_DATE`, set to the committed date, so an up-to-date rebuild is byte-for-byte identical. The script then runs all parser, engine, golden and browser smoke tests. Every run publishes the parser-exceptions and validation reports as artifacts.

### 17.7 Manual acceptance

Open with the network disconnected in current Chrome, Edge, Firefox and Safari; print; keyboard-only and screen-reader pass.

---

## 18. Error Handling

User-readable messages for: no plans for the location; no rate for the selected circumstances; invalid input values (inline); complex or unresolved terms (in results and detail); invalid imported scenario (with the specific reason); scenario from a different plan year; export failure; storage unavailable. The application never substitutes an unrelated benefit, network record, enrollment type or rate.

---

## 19. Performance

Service-area rows are aggregated per option at build time and benefit terms are interned. Each recalculation evaluates every available plan four times (scenario, 50 %, 150 %, presets), which takes about 4 ms for a 35-plan county in Node on a standard workstation. Detail tables are rendered only when opened.

---

## 20. Security Considerations

- Workbook text is untrusted: JSON-encoded at build time with `<` escaped, and rendered with `textContent`.
- No `eval`, `Function`, inline event handlers, remote scripts or dynamic script injection; CSP enforces this.
- Imported scenarios: maximum 100 KB; strict schema (unknown properties rejected; numbers bounded; strings must match known states, counties, enrollment types, rate categories and frequencies).
- CSV export guards against spreadsheet formula injection.
- External links use `rel="noopener noreferrer"`; the page sets `referrer` to `no-referrer`.

---

## 21. Known Limitations and User Notices

Displayed before results:

- Results are estimates based on user-entered utilization and allowed-charge assumptions.
- Provider participation and drug formulary status are not verified.
- Coinsurance estimates depend on assumed allowed charges; balance billing is not included.
- Per-person deductibles and out-of-pocket maximums assume an even spread unless the user splits use by person; claim order and some conditions are simplified.
- Only in-network benefits are estimated; Medicare coordination is not modeled.
- Official plan brochures control when they differ from this tool.

---

## 22. Development Phases

### Phase 1: Data pipeline and validation — *done in initial version*

Workbook readers; identifier normalization; joins; FIPS repair and ZIP splitting; county conflicts; benefit and drug-tier parsing; normalized JSON; validation and exception reports; parser unit tests.

### Phase 2: Minimum viable application — *done in initial version*

Location filtering with conditional ZIP; enrollment and premium selection; deductibles, OOP maximums and accounts; copays, coinsurance, per-day copays; drug categories; deductible defaults by plan type; sortable results with confidence groups; plan detail breakdown; presets, sensitivity range and worst case.

### Phase 3: Hardening — *partly done*

Done: CSV/JSON export, scenario import, share link, local save/clear, print layout, CSP, engine and golden tests, browser smoke test.
CI (build up-to-date check plus all tests on every push) is also done.
Remaining (tracked as GitHub issues): cited allowed-charge table; manual review of parser exceptions with an override file; KX contribution verification; accessibility audit; cross-browser test.

### Phase 4: Extended model

Done: embedded per-person deductibles and out-of-pocket maximums (#4); visit limits and copay-plus-coinsurance terms (#5). Remaining: out-of-network estimates for PPO/POS; Medicare coordination; hosted deployment.

---

## 23. Deliverables

| Deliverable | Path |
|---|---|
| Standalone offline application | `dist/fehb-2027-cost-comparator.html` |
| Build entry point | `build.py` |
| Data pipeline and parser | `pipeline/build_data.py`, `pipeline/benefit_parser.py`, `pipeline/config/2027.json` |
| Application source | `src/` |
| Normalized data | `generated/fehb-2027.json` |
| Validation report | `reports/data-validation-report.json` |
| Parser exceptions | `reports/parser-exceptions.csv` |
| Calculation methodology | `docs/calculation-methodology.md` |
| Tests and golden scenarios | `tests/` |
| Build and usage instructions | `README.md` |

---

## 24. Acceptance Criteria

1. All four source workbooks are represented in the normalized data.
2. All plan options and enrollment variants pass referential-integrity checks.
3. Plans are filtered by nationwide, statewide, countywide and partial-county ZIP rules.
4. Annual employee premiums match the source for the selected rate and frequency.
5. Copays, coinsurance and deductibles calculate as in §12, verified by unit tests.
6. Deductible, account and OOP fields use the selected enrollment type.
7. Unparsed or complex terms are visible and never silently converted to numbers.
8. The breakdown reproduces the displayed total (verified for every plan).
9. The application works with the network disconnected and makes no network requests.
10. No external resources or telemetry are present; the CSP blocks them.
11. CSV, JSON, print, share link, import and reset functions work.
12. Accessibility and keyboard-navigation checks pass.
13. The limitations notice must be acknowledged before results appear.

---

## 25. Initial Release Scope

The first release prioritizes trustworthy comparison over modeling every nuance: service-area eligibility, correct premiums, enrollment-specific deductibles and OOP maximums, HSA/HRA treatment, copays, coinsurance with editable allowed charges, drug categories, light/heavy/your-scenario views with sensitivity, transparent breakdowns, and confidence and exception reporting. Embedded family accumulators, claim sequencing, visit limits, out-of-network estimates and Medicare rules will be added only when each rule can be shown exactly and tested.

---

## Appendix A: Core Formula Summary

```text
Annual Premium        = Employee Premium per Period × Periods per Year
Per-unit member cost  = deductible portion + (copay | coinsurance × remaining charge), capped by remaining OOP
Net Estimate          = Annual Premium + Medical Cost + Rx Cost − HSA Contribution − min(HRA, Medical + Rx)
Sensitivity range     = Net Estimate with allowed charges × 0.5 and × 1.5
Worst Case            = Annual Premium + OOP Max (+ separate Rx OOP) − HSA − min(HRA, OOP total)
```

## Appendix B: Data-Version Metadata

The generated application embeds and displays: plan year; each source file name and SHA-256; build date; data schema version; calculation-methodology version; engine version; assumptions version; validation status.
