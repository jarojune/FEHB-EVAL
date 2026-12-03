# Design Document: 2027 FEHB Offline Cost Comparison Application

**Document version:** 1.0  
**Date:** December 3, 2026  
**Status:** Proposed design  
**Intended output:** A self-contained, offline HTML application for comparing 2027 Federal Employees Health Benefits (FEHB) plan costs.

---

## 1. Executive Summary

This document defines the design for a single-file, offline HTML application that helps a user compare 2027 FEHB healthcare options based on total estimated annual out-of-pocket cost, including the employee share of premiums.

The application will combine four public-use FEHB workbooks:

1. `2027-fehb-plan-benefits_12022026.xlsx`
2. `2027-fehb-plan-key_10152026.xlsx`
3. `2027-fehb-rates_092926.xlsx`
4. `2027-fehb-service-area_10092026.xlsx`

The application will:

- Determine which plan options are available in the user's location.
- Select the correct enrollment type, rate category, and premium frequency.
- Annualize the employee share of premiums.
- Estimate medical and prescription cost sharing from a user-defined utilization scenario.
- Account for deductibles, copays, coinsurance, plan-funded medical accounts, applicable reimbursements, and out-of-pocket maximums to the extent supported by the source data.
- Display uncertainty and unresolved benefit language rather than presenting unsupported precision.
- Operate without internet connectivity, external libraries, telemetry, or remote resources.

The application is a comparison aid. It will not make official eligibility, coverage, enrollment, provider-network, or claim-adjudication determinations.

---

## 2. Problem Statement

FEHB plan comparisons require combining information that is distributed across plan identity, premium, benefit, and geographic service-area datasets. Premium alone is not sufficient to compare plans. A lower-premium plan may have a higher deductible, higher coinsurance, a narrower service area, or less favorable prescription coverage. Conversely, a higher-premium plan may reduce expected cost under a high-utilization scenario.

The program must therefore compare plans using multiple cost perspectives:

- Annual employee premiums.
- Estimated annual medical and prescription cost sharing.
- Plan-funded medical-account contributions.
- Applicable Medicare-related reimbursements.
- Deductible and out-of-pocket exposure.
- Maximum or potentially unbounded financial exposure.
- Confidence in the estimate.

Many benefit fields contain semi-structured text, such as `$35 Copayment`, `20% Coinsurance`, `Member Pays All Charges`, or more complex conditions in an accompanying additional-details field. The system must retain the original language, parse only recognized patterns, and identify assumptions and unresolved terms.

---

## 3. Goals

### 3.1 Primary Goals

1. Provide a transparent comparison of estimated annual plan cost, including premiums.
2. Filter out plans that do not serve the user's selected location.
3. Support Self, Self Plus One, and Self & Family enrollment.
4. Support all rate categories and payment frequencies represented in the rates workbook.
5. Model common medical services and prescription tiers.
6. Show both estimated cost and financial-risk measures.
7. Preserve and display the source benefit language used in each calculation.
8. Operate as a standalone HTML file with no network dependency.
9. Avoid collecting personally identifiable or protected health information.
10. Make the data transformation and calculation rules reproducible and testable.

### 3.2 Secondary Goals

- Allow comparison of selected plans side by side.
- Export results to CSV or JSON.
- Print a concise comparison report.
- Save a scenario locally only when the user explicitly enables that function.
- Provide user overrides for complex or unparsed benefit terms.
- Make annual cost assumptions editable.

---

## 4. Non-Goals

The initial application will not:

- Perform FEHB enrollment.
- Determine official eligibility.
- Verify whether a specific physician, hospital, pharmacy, or drug is covered.
- Retrieve current provider directories, formularies, negotiated prices, or claims data.
- Predict claim adjudication.
- Calculate tax effects of premium conversion.
- Calculate balance billing.
- Guarantee that every deductible, accumulator, visit limit, or Medicare coordination rule is fully modeled.
- Request names, birth dates, diagnoses, medical record numbers, provider names, or free-text health histories.
- Replace plan brochures, carrier guidance, or official FEHB resources.

---

## 5. Source Data Assessment

### 5.1 Plan Benefits Workbook

**File:** `2027-fehb-plan-benefits_12022026.xlsx`

The workbook contains 236 benefit records and 171 columns. It represents 118 plan options, each with one in-network record and one out-of-network record.

Relevant fields include:

- Plan code and option name.
- Brochure number and plan name.
- Plan option type.
- Annual deductibles by enrollment type.
- Plan medical-account type and contributions.
- Net deductibles.
- Medical out-of-pocket maximums.
- Prescription out-of-pocket maximums.
- Prescription tiers 0 through 6.
- Mail-order pharmacy availability.
- Medicare coordination and reimbursement fields.
- Primary care, specialist, urgent care, and emergency care.
- Inpatient and outpatient hospital and surgery costs.
- Diagnostic testing and advanced imaging.
- Therapy, behavioral health, maternity, durable medical equipment, and other services.
- Additional-details fields associated with many benefit values.

The benefit values are semi-structured. Raw values must be retained even after parsing.

### 5.2 Plan Key Workbook

**File:** `2027-fehb-plan-key_10152026.xlsx`

The workbook contains 354 records and 16 columns. It represents 118 plan options across three enrollment types.

Relevant fields include:

- Carrier name.
- Plan option name.
- Plan code.
- Plan code name.
- Full enrollment code.
- Enrollment type.
- Network type.
- Plan option type.
- Drug-list identifiers.
- Brochure number and name.
- Carrier phone number.
- Carrier, Summary of Benefits and Coverage, provider-directory, and formulary URLs.

This workbook will provide the authoritative enrollment-code relationship and primary plan identity information.

### 5.3 Rates Workbook

**File:** `2027-fehb-rates_092926.xlsx`

The workbook contains 6,018 rate records. It includes:

- Plan code.
- Enrollment-code suffix.
- Rate type.
- Plan option type.
- Enrollment type.
- Premium frequency.
- Employee share.
- Government share.
- Plan name.

Rate categories include the dataset labels:

- `NP Active`
- `Annuitant`
- `FDIC`
- `Former Spouse Enrollee`
- `Temporary Continuation of Coverage (TCC)`

Most rate categories include biweekly, every-four-weeks, monthly, and semi-monthly representations. Annuitant rates are monthly. Annualized representations differ only by minor rounding in the source data, but the application will use the frequency selected by the user.

### 5.4 Service Area Workbook

**File:** `2027-fehb-service-area_10092026.xlsx`

The workbook contains 9,822 service-area records covering the same 118 plan options.

Relevant fields include:

- Option name.
- Plan code and plan name.
- Nationwide indicator.
- State code.
- Statewide indicator.
- County name.
- County FIPS code.
- Countywide indicator.
- ZIP code.

The service-area `Enrollment Code` field does not match the FEHB enrollment codes in the plan-key and rates data. It will be retained as source metadata but will not be used to join enrollment or rate records.

---

## 6. Data Relationships

### 6.1 Canonical Plan-Option Identifier

The canonical plan-option identifier will be constructed from:

```text
planOptionId = uppercase(planCode) + "::" + normalize(optionName)
```

`normalize(optionName)` will:

- Convert text to lowercase.
- Trim leading and trailing whitespace.
- Collapse repeated whitespace.
- Remove punctuation for matching purposes.
- Preserve the original display value separately.

### 6.2 Enrollment Identifier

The plan-key workbook contains the full enrollment code. In the rates workbook, the enrollment-code value may be a one-character suffix. When it is a suffix, the build pipeline will reconstruct the full value:

```text
fullEnrollmentCode = planCode + enrollmentCodeSuffix
```

The reconstructed value must match exactly one plan-key enrollment record.

### 6.3 Expected Cardinality

The build should validate the following expected relationships:

- 118 canonical plan options.
- Two benefits records per plan option: in-network and out-of-network.
- Three plan-key enrollment records per plan option.
- One applicable rate per enrollment code, rate category, and payment frequency.
- One or more service-area records per plan option.

Any mismatch will be recorded as a build error or a documented exception.

---

## 7. Proposed System Architecture

The solution will have two major components.

### 7.1 Build-Time Data Pipeline

A Python program will:

1. Read the four Excel workbooks.
2. Validate required sheets and columns.
3. Preserve identifiers as strings, including leading zeros.
4. Normalize plan-option identifiers.
5. Reconstruct and validate full enrollment codes.
6. Parse currency and percentage fields.
7. Parse recognized cost-sharing language.
8. Retain all raw source text.
9. Aggregate service-area records.
10. Generate a compact normalized JSON object.
11. Embed the JSON, JavaScript, and CSS into a single HTML document.
12. Produce validation and parser-exception reports.

The Excel workbooks will not be required at application runtime.

### 7.2 Runtime Offline Application

The runtime application will use:

- One HTML file.
- Embedded CSS.
- Embedded vanilla JavaScript.
- Embedded JSON data.
- No external images, fonts, scripts, style sheets, or network calls.

The runtime will perform filtering, calculation, sorting, display, printing, and export entirely in the browser.

---

## 8. Runtime Data Model

### 8.1 Plan Option

```javascript
{
  id: "10::standardoption",
  planCode: "10",
  carrierName: "Blue Cross and Blue Shield",
  optionName: "Standard Option",
  planName: "Blue Cross and Blue Shield Service Benefit Plan Standard Option",
  networkType: "PPO",
  planOptionType: "Traditional",
  brochureNumber: "RI 71-005",
  references: {
    carrierUrl: "...",
    sbcUrl: "...",
    providerDirectoryUrl: "...",
    formularyUrl: "..."
  },
  enrollments: [],
  benefits: {},
  serviceArea: {}
}
```

### 8.2 Enrollment Variant

```javascript
{
  enrollmentCode: "105",
  enrollmentType: "Self & Family",
  rates: {
    "NP Active": {
      "Biweekly": {
        employeePays: 0,
        governmentPays: 0
      },
      "Monthly": {
        employeePays: 0,
        governmentPays: 0
      }
    }
  }
}
```

### 8.3 Benefit Term

```javascript
{
  rawText: "20% Coinsurance",
  additionalDetails: "",
  type: "coinsurance",
  amount: null,
  rate: 0.20,
  deductibleApplies: "unknown",
  covered: true,
  unit: "per service",
  confidence: "high",
  parserNotes: []
}
```

### 8.4 Service Area

```javascript
{
  nationwide: false,
  statewideStates: ["VA"],
  countyFips: ["51059"],
  zipCodes: ["22030"],
  sourceRecordCount: 14
}
```

---

## 9. Benefit Parsing Design

### 9.1 Supported Types

The parser will identify:

- `copay`
- `coinsurance`
- `member_pays_nothing`
- `member_pays_all`
- `not_covered`
- `not_applicable`
- `complex`
- `unparsed`

### 9.2 Examples

| Source text | Parsed result |
|---|---|
| `$35 Copayment` | Copay of $35 |
| `20% Coinsurance` | Coinsurance rate of 0.20 |
| `Member Pays Nothing` | Member cost of $0 |
| `Member Pays All Charges` | Member pays assumed allowed charge |
| `Not applicable` | No applicable benefit calculation |

### 9.3 Additional-Detail Processing

The parser will search additional-details fields for qualifiers such as:

- After deductible.
- Deductible waived.
- Per visit.
- Per day.
- Per admission.
- Copay plus coinsurance.
- Visit or day limits.
- Preferred or non-preferred provider requirements.
- Minimum or maximum member charge.
- Medicare-specific conditions.

The parser will assign a confidence level:

- **High:** direct fixed copay, direct percentage, explicit zero, or explicit all-charges language.
- **Medium:** recognized term with a clear qualifier.
- **Low:** multiple conditions or incomplete deductible/accumulator information.
- **Unresolved:** no reliable automated interpretation.

The application will not silently calculate unresolved terms.

---

## 10. User Inputs

### 10.1 Eligibility and Premium Inputs

- State.
- County or county FIPS.
- Optional ZIP code.
- Enrollment type.
- Rate category.
- Premium frequency.
- Network scenario.
- Optional Medicare coordination status.

### 10.2 Utilization Inputs

The application will request annual service quantities, not diagnoses or narrative medical histories.

Initial service categories:

- Primary-care visits.
- Specialist visits.
- Urgent-care visits.
- Emergency visits.
- Inpatient admissions.
- Outpatient surgeries.
- Routine diagnostic tests.
- Advanced imaging.
- Physical therapy.
- Occupational therapy.
- Speech therapy.
- Behavioral-health professional visits.
- Behavioral-health inpatient or outpatient services.
- Maternity services.
- Durable medical equipment.
- Prescription fills by tier.
- User-defined custom services.

### 10.3 Allowed-Charge Assumptions

For services with coinsurance or full-charge language, the user must be able to enter or modify an illustrative allowed charge.

The interface may provide editable default values, but they must be labeled as assumptions rather than FEHB-provided prices.

---

## 11. Plan Availability Logic

A plan option is eligible when at least one of the following conditions is satisfied:

```text
nationwide = yes
OR
state matches and statewide = yes
OR
county FIPS matches and countywide = yes
OR
ZIP exactly matches a listed ZIP
```

State and county will be the primary location inputs. The source files do not provide a comprehensive ZIP-to-county crosswalk. The initial application will therefore not infer a county from a ZIP unless a separately sourced, versioned crosswalk is added during the build process.

The program should explain why each plan was included, such as:

- Nationwide plan.
- Available statewide in Virginia.
- Available in Fairfax County, Virginia.
- Available for the entered ZIP code.

---

## 12. Cost Calculation Model

### 12.1 Annual Premium

```text
annualPremium = employeePremiumPerPeriod × periodsPerYear
```

| Frequency | Periods per year |
|---|---:|
| Biweekly | 26 |
| Every Four weeks | 13 |
| Semi-Monthly | 24 |
| Monthly | 12 |

The application will not add multiple representations of the same premium.

### 12.2 Direct Copay

```text
memberCost = serviceCount × copayAmount
```

### 12.3 Coinsurance

```text
memberCost = serviceCount × assumedAllowedCharge × coinsuranceRate
```

Deductible handling will be applied when the source language or user setting indicates that the service is deductible-applicable.

### 12.4 Member Pays All Charges

```text
memberCost = serviceCount × assumedAllowedCharge
```

This is still only an illustrative allowed-charge estimate and does not include potential balance billing.

### 12.5 Deductible

The engine will maintain an annual deductible accumulator for deductible-applicable services. The enrollment-type-specific deductible will be used.

Because the source files do not fully describe claim order or every embedded family-deductible rule, the application will:

- Identify the deductible assumption used.
- Allow a user override.
- Avoid claiming an exact claim-by-claim result.
- Optionally calculate a low-to-high range when claim order can materially change the estimate.

### 12.6 Out-of-Pocket Maximum

The application will cap modeled covered member spending at the applicable out-of-pocket maximum only when the data clearly supports that treatment.

Medical and prescription maximums will be tracked separately when the source indicates separate limits. The engine will not assume that an absent prescription maximum is an additional unlimited maximum or that two displayed maximums must always be added.

Out-of-network exposure will be labeled as potentially unbounded when no applicable maximum is supplied or the member may be responsible for all charges.

### 12.7 Medical-Account Contribution

Plan-funded account contributions will be displayed as a separate reduction:

```text
netScenarioCost = premium + modeledMemberCost - usableAccountContribution
```

The reduction cannot make modeled healthcare spending less than zero. Net deductible values may be displayed, but account contributions must not be subtracted twice.

### 12.8 Medicare Reimbursement

Medicare-related reimbursement will be included only when:

- The user selects the applicable Medicare status.
- The source data provides a reimbursement value.
- Any known source requirements are satisfied or explicitly acknowledged.

The application will show the reimbursement as a separate calculation line.

### 12.9 Net Estimated Annual Cost

```text
netEstimatedAnnualCost =
    annualEmployeePremium
  + estimatedMedicalMemberCost
  + estimatedPrescriptionMemberCost
  - usableMedicalAccountContribution
  - applicableReimbursement
```

### 12.10 Illustrative Maximum Exposure

```text
illustrativeMaximumExposure =
    annualEmployeePremium
  + applicableMedicalOutOfPocketMaximum
  + clearlySeparatePrescriptionMaximum
  - usableMedicalAccountContribution
  - applicableReimbursement
```

If the out-of-pocket exposure is not bounded by the available data, the application will display `Not bounded by available data` rather than a misleading number.

---

## 13. Comparison and Ranking

The result table will support sorting by:

- Net estimated annual cost.
- Annual employee premium.
- Estimated medical cost.
- Estimated prescription cost.
- Deductible.
- Out-of-pocket maximum.
- Illustrative maximum exposure.
- Number of unresolved benefit terms.
- Estimate confidence.

The default ranking should use net estimated annual cost, but every ranked result must also show its confidence and unresolved-term count.

A plan with materially unresolved terms should not appear to be definitively cheaper than a fully calculable plan. The application may group results into:

- Higher-confidence comparison.
- Comparison requires assumptions.
- Insufficient information for reliable ranking.

---

## 14. User Interface Design

### 14.1 Screen 1: Circumstances

Controls:

- State.
- County.
- Optional ZIP.
- Enrollment type.
- Rate category.
- Premium frequency.
- Medicare coordination.
- Network preference.

The screen will display the number of eligible plan options before proceeding.

### 14.2 Screen 2: Expected Healthcare Use

A table will contain:

- Service category.
- Annual quantity.
- Allowed-charge assumption.
- Optional cost override.
- Explanation or help text.

Functions:

- Clear scenario.
- Load an illustrative low-use scenario.
- Load an illustrative moderate-use scenario.
- Load an illustrative high-use scenario.
- Import a previously saved scenario.

Illustrative scenarios must not be presented as actuarial predictions.

### 14.3 Screen 3: Results

Recommended columns:

- Plan and option.
- Network type.
- Annual premium.
- Estimated medical cost.
- Estimated prescription cost.
- Account contribution.
- Reimbursement.
- Net estimated annual cost.
- Illustrative maximum exposure.
- Confidence.
- Unresolved terms.

Functions:

- Sort and filter.
- Select plans for side-by-side comparison.
- Open plan details.
- Print comparison.
- Export CSV.
- Export scenario and results as JSON.

### 14.4 Plan Detail View

The detail view will show:

- Plan identity and enrollment code.
- Premium calculation.
- Deductible and account information.
- Medical and prescription cost breakdown.
- Out-of-pocket limits.
- In-network and out-of-network benefit language.
- Each assumption used.
- Unresolved or low-confidence terms.
- Brochure number.
- Carrier, provider-directory, and formulary references.

External links will be informational only and will not be required for offline calculation.

---

## 15. Offline and Privacy Design

The application will:

- Make no network requests.
- Load no remote resources.
- Include no analytics or telemetry.
- Use no cookies.
- Avoid collecting names or identifying information.
- Avoid requesting diagnoses or free-text medical narratives.
- Keep scenario information in memory by default.
- Use browser local storage only after explicit user action.
- Provide a `Clear locally saved data` function.

A content security policy should be included where compatible with the single-file design. The build should minimize dynamic HTML insertion and use safe text rendering for all source strings.

---

## 16. Accessibility and Usability

The application should meet practical accessibility requirements, including:

- Semantic headings and landmarks.
- Explicit labels for form controls.
- Keyboard-operable controls.
- Visible focus indicators.
- Sufficient color contrast.
- No reliance on color alone.
- Screen-reader labels for sortable tables.
- Plain-language explanations for cost terminology.
- Responsive layout for common desktop and tablet widths.
- Print-friendly output.

Currency values should use consistent formatting and preserve a clear distinction between annual and per-period amounts.

---

## 17. Validation and Testing

### 17.1 Build-Time Data Tests

The build must verify:

- Required files, sheets, and columns are present.
- Plan and enrollment identifiers are loaded as strings.
- Leading zeros are preserved in FIPS and ZIP values.
- The expected 118 plan options are represented.
- Each plan option has in-network and out-of-network benefit records.
- Each plan option has three enrollment variants.
- Every enrollment variant has the expected rate relationships.
- No canonical plan-option identifiers collide.
- No required plan-key, benefits, rate, or service-area record is orphaned.
- All malformed currency and percentage values are logged.
- All unparsed benefit values are included in the exception report.

### 17.2 Calculation Unit Tests

Tests will cover:

- Premium annualization for every frequency.
- Self, Self Plus One, and Self & Family field selection.
- Fixed copay multiplication.
- Coinsurance using an allowed-charge assumption.
- Member-pays-all logic.
- Zero-cost and not-applicable logic.
- Deductible accumulation.
- Account-contribution treatment.
- Medical and prescription maximums.
- Medicare reimbursement.
- Nationwide, statewide, county, and ZIP eligibility.
- Missing and complex data.
- Rounding to cents.

### 17.3 Golden Scenario Tests

A set of known scenarios will be maintained. Each scenario will define:

- Location.
- Enrollment type.
- Rate category.
- Premium frequency.
- Utilization quantities.
- Allowed-charge assumptions.
- Expected eligible plans.
- Expected premium and cost calculations for selected plans.

These tests will detect unintended changes when the source files or parser are updated.

### 17.4 Offline Tests

Acceptance testing will verify that:

- The application opens from a local file path.
- Core functions operate with the network disconnected.
- Browser developer tools show no network requests.
- Printing works without remote resources.
- CSV and JSON exports work locally.
- The application does not require installation or a local web server.

### 17.5 Browser Tests

Test the final HTML in multiple modern desktop browsers. Any browser-specific limitation will be documented in the release notes.

---

## 18. Error Handling

The application will use user-readable messages for:

- No plans available for the selected location.
- No rate available for the selected enrollment circumstances.
- Missing allowed-charge assumption.
- Complex benefit term not modeled.
- Invalid imported scenario.
- Inconsistent source data.
- Export failure.

The application must not silently substitute an unrelated benefit, network record, enrollment type, or rate.

---

## 19. Performance

The source data contains fewer than 20,000 rate and service-area records combined, plus smaller plan and benefit datasets. This is appropriate for a client-side application after normalization.

Optimizations will include:

- Aggregating service-area rows by plan option during the build.
- Avoiding duplicate plan identity strings.
- Pre-indexing plans by state, county FIPS, and ZIP.
- Pre-indexing rates by full enrollment code, rate category, and frequency.
- Rendering only visible result rows when necessary.
- Deferring detailed cost breakdown rendering until a plan is opened.

The application should calculate and display ordinary comparison scenarios without a noticeable delay on a standard workstation.

---

## 20. Security Considerations

- Treat workbook text as untrusted input during HTML generation.
- JSON-encode all embedded source strings.
- Do not construct executable code from workbook values.
- Render source values with text-safe DOM operations.
- Validate imported scenario JSON against a strict schema.
- Reject unexpected properties and executable content.
- Do not use `eval`, `Function`, remote scripts, or dynamic script injection.
- Limit imported file size.
- Keep all computations on the local device.

---

## 21. Known Limitations and User Notices

The application must prominently state that:

- Results are estimates based on user-entered utilization and allowed-charge assumptions.
- Provider participation is not verified.
- Prescription formulary status is not verified for a specific medication.
- Coinsurance estimates depend on assumed allowed charges.
- Balance billing is not included.
- Family deductible and accumulator behavior may be simplified.
- Claim order can affect deductible calculations.
- Complex benefit conditions may require manual review.
- Medical and prescription out-of-pocket maximum relationships may vary.
- External reference links may require internet access and may change.
- Official plan brochures and carrier guidance control when they differ from this tool.

---

## 22. Development Phases

### Phase 1: Data Pipeline and Validation

- Implement workbook readers.
- Normalize plan and enrollment identifiers.
- Join all four datasets.
- Implement basic benefit parser.
- Produce normalized JSON.
- Produce a validation report and parser-exception report.

### Phase 2: Minimum Viable Application

- Implement location filtering.
- Implement enrollment and premium selection.
- Display deductibles, contributions, and maximums.
- Calculate fixed copays and simple coinsurance.
- Display sortable comparison results.
- Add plan detail view.

### Phase 3: Detailed Cost Model

- Add deductible applicability.
- Add prescription-tier modeling.
- Add account contributions.
- Add Medicare coordination and reimbursements.
- Add confidence scoring and uncertainty explanations.
- Add user overrides and optional cost ranges.

### Phase 4: Export, Accessibility, and Quality Assurance

- Add CSV and JSON export.
- Add import and optional local scenario storage.
- Add print layout.
- Complete accessibility review.
- Complete offline and browser testing.
- Finalize methodology and release notes.

---

## 23. Proposed Deliverables

1. `2027-fehb-cost-comparator.html` — standalone offline application.
2. `build_fehb_app.py` — reproducible source-data build pipeline.
3. `calculation-methodology.md` — formulas, assumptions, and limitations.
4. `data-validation-report.json` — source counts, key relationships, and validation results.
5. `parser-exceptions.csv` — source benefit values requiring review or manual treatment.
6. `test-scenarios.json` — repeatable calculation and eligibility test cases.
7. `README.md` — build and usage instructions.

---

## 24. Acceptance Criteria

The application will be considered ready for initial release when:

1. All four source workbooks are represented in the normalized data.
2. All expected plan options and enrollment variants pass referential-integrity checks.
3. Plans can be filtered by nationwide, statewide, county, and exact-ZIP service rules.
4. Annual employee premiums are calculated from the selected rate and frequency.
5. Fixed copays and simple coinsurance terms calculate correctly.
6. Deductible, account-contribution, and out-of-pocket fields use the correct enrollment type.
7. Unparsed or complex terms are visible and are not silently converted to numeric values.
8. The calculation breakdown reproduces the displayed total.
9. The application operates with the network disconnected.
10. No external resources or telemetry are present.
11. CSV, JSON, print, and reset functions operate correctly.
12. Required accessibility and keyboard-navigation tests pass.
13. The limitations notice is displayed before the user relies on comparison results.

---

## 25. Recommended Initial Implementation Decision

The first release should prioritize trustworthy comparison over attempting to model every benefit nuance. It should include:

- Service-area eligibility.
- Correct employee premiums.
- Enrollment-specific deductibles and out-of-pocket maximums.
- Plan-funded account contributions.
- Fixed copays.
- Simple coinsurance using editable allowed-charge assumptions.
- Prescription tiers.
- Transparent calculation details.
- Confidence and exception reporting.

Complex claim sequencing, embedded family accumulators, mixed facility/provider charges, and conditional Medicare rules should be added only when the implementation can show the exact rule and test it reliably.

---

## Appendix A: Core Formula Summary

```text
Annual Premium
  = Employee Premium per Period × Periods per Year

Copay Cost
  = Annual Service Quantity × Copay

Coinsurance Cost
  = Annual Service Quantity × Assumed Allowed Charge × Coinsurance Rate

Full-Charge Cost
  = Annual Service Quantity × Assumed Allowed Charge

Net Estimated Annual Cost
  = Annual Premium
  + Estimated Medical Member Cost
  + Estimated Prescription Member Cost
  - Usable Plan Account Contribution
  - Applicable Reimbursement

Illustrative Maximum Exposure
  = Annual Premium
  + Applicable Medical Out-of-Pocket Maximum
  + Clearly Separate Prescription Maximum
  - Usable Plan Account Contribution
  - Applicable Reimbursement
```

## Appendix B: Data-Version Metadata

The generated application should embed and display:

- Benefits source: `2027-fehb-plan-benefits_12022026.xlsx`
- Plan-key source: `2027-fehb-plan-key_10152026.xlsx`
- Rates source: `2027-fehb-rates_092926.xlsx`
- Service-area source: `2027-fehb-service-area_10092026.xlsx`
- Application build date.
- Application version.
- Calculation-methodology version.
- Source validation status.
