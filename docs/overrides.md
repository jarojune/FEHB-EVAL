# Correcting benefit terms (overrides)

The pipeline parses each plan's benefits from OPM's workbook. Some entries can't be parsed reliably, and a few are wrong or incomplete compared with the plan's brochure. `reports/parser-exceptions.csv` lists the terms that need review. This guide explains how to correct one.

## When to use an override, and when to change the parser

- **Change the parser** (`pipeline/benefit_parser.py`) when the same wording appears in many plans. Examples: "per day, up to $875 maximum", or "Prior authorization required". Add a test in `tests/test_parser.py`.
- **Write an override** when one plan's term is wrong or incomplete and only its brochure can settle it. Examples: a specialty tier listed as "Not applicable", or a coinsurance whose per-fill maximum the workbook leaves out.

Work through the highest-impact rows first: common services (office visits, labs, generic and brand drugs), then large-dollar services (hospital stays, surgery, specialty drugs).

## Find the brochure

Plan brochures are on OPM's site:

```
https://www.opm.gov/healthcare-insurance/healthcare/plan-information/plans/pdf/<year>/brochures/<number>.pdf
```

`<number>` is the plan's brochure number without the "RI " prefix, for example `71-015`. The plan's detail view shows the brochure number; it is also `brochureNumber` in `generated/fehb-<year>.json`. Cite the page number printed on the page, not the PDF viewer's page.

## Write the entry

Add an object to `overrides` in `pipeline/overrides/<year>.json`:

```json
{
  "planId": "44::high",
  "network": "in",
  "field": "Rx specialty",
  "expect": { "raw": "Preferred Specialty Tier - Not applicable", "details": "" },
  "term": { "type": "coinsurance", "rate": 0.30, "maxPerUnit": 160, "deductible": "waived" },
  "citation": {
    "document": "2027 SAMBA Health Benefit Plan brochure (RI 71-015)",
    "page": "82",
    "url": "https://www.opm.gov/healthcare-insurance/healthcare/plan-information/plans/pdf/2027/brochures/71-015.pdf"
  },
  "reviewed": "2026-12-03",
  "reviewer": "Your name",
  "note": "Specialty drugs are 30% of the Plan allowance, $160 maximum per 30-day fill. No deductible for prescriptions (page 74)."
}
```

| Key | Meaning |
|---|---|
| `planId`, `network`, `field` | Copy them from `reports/parser-exceptions.csv` (without any `[labs]` or `[xray]` suffix). `network` is `in` or `out`. `field` is the workbook column, such as `Urgent Care`, or `Rx <category>`, where the category is `preventive`, `generic`, `preferredBrand`, `nonPreferred` or `specialty`. |
| `service` | Optional, only for the `Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)` field, which feeds two estimate services: `labs` or `xray`. Without it, the correction applies to both. |
| `expect` | The workbook's `raw` and `details` text, copied exactly from the exceptions report. If OPM later changes that text, the build stops and asks you to review the entry again. For an `Rx` category the workbook lists no tier for, use `{ "raw": "" }`: the correction then supplies the category. |
| `term` | The corrected term. Fields you leave out are reset to their defaults, so give every field the brochure supports. |
| `citation` | `document` and `page` are required; `url` is recommended. |
| `reviewed`, `reviewer`, `note` | The review date (YYYY-MM-DD), who checked the brochure (optional), and a plain explanation that the detail view shows. |

Term fields:

| Field | Values |
|---|---|
| `type` | `copay`, `coinsurance`, `nothing`, `all` (not covered; doesn't count toward the out-of-pocket maximum) or `not_applicable` |
| `amount` | Copay in dollars (required for `copay`) |
| `rate` | Coinsurance as a fraction, e.g. `0.3` (required for `coinsurance`) |
| `perDay`, `capPerAdmission` | Per-day copay, and its maximum per stay |
| `minPerUnit`, `maxPerUnit` | Coinsurance floor and ceiling per visit or fill, e.g. "40% or $75, whichever is greater" → `minPerUnit: 75` |
| `deductible` | `applies`, `waived` or `unspecified` (use the engine's default rule) |
| `limit` | `{"units": 20, "group": null}`: visits beyond 20 per person per year are not covered. Give `group` (e.g. `"occupationalTherapy+physicalTherapy"`) to share the count across services. |
| `after` | `{"units": 10, "term": {"type": "coinsurance", "rate": 0.3, "deductible": "applies"}, "group": "office1"}`: after the first 10 units per person, `term` applies. |
| `plusCopay` | `{"amount": 200, "perDay": true, "capPerAdmission": 1000}`: a copay paid in addition to coinsurance. |
| `sepDeductible` | `{"amount": 500, "key": "hospital"}`: a separate deductible pool shared by all terms with the same key. |

## Deductibles, out-of-pocket maximums and account amounts (`amounts`)

When the workbook gives one of these amounts wrongly for a plan, add an object to `amounts` in the same file:

```json
{
  "planId": "UX::basicoption",
  "network": "in",
  "enrollmentType": "Self",
  "field": "oopMax",
  "expect": { "raw": "$6,000" },
  "value": 6500,
  "citation": { "document": "2027 Medical Mutual of Ohio brochure (RI 73-017)", "page": "23", "url": "https://www.opm.gov/.../73-017.pdf" },
  "reviewed": "2026-12-03",
  "reviewer": "Your name",
  "note": "Basic Option out-of-pocket maximum is $6,500 for Self Only. The workbook's $6,000 is the Standard Option's amount."
}
```

| Key | Meaning |
|---|---|
| `enrollmentType` | `Self`, `Self Plus One` or `Self & Family` |
| `field` | `deductible`, `oopMax`, `rxOopMax` or `accountAmount` |
| `expect` | The workbook's text for the amount, copied exactly (e.g. `"$6,000"`). If OPM changes it, the build stops. |
| `value` | The brochure's amount in dollars |

The detail view labels the amount "Corrected from brochure" and shows the workbook's value. A corrected Self Only amount is also the per-person limit for family enrollments (methodology §3.2), so no `familyLimits` entry is needed for it.

## Prescription out-of-pocket maximum: combined or separate (`rxOopModes`)

The build infers whether a plan's prescription out-of-pocket maximum is part of its medical maximum (**combined**) or a second limit on top of it (**separate**): equal amounts or combining words mean combined, anything else separate (methodology §3, "Out-of-pocket maximum"). Equal amounts can still be two limits, so when the brochure says which, add an object to `rxOopModes`:

```json
{
  "planId": "JK::highoption",
  "network": "in",
  "mode": "separate",
  "citation": { "document": "2027 TakeCare Insurance Company brochure (RI 73-776)", "page": "24", "url": "https://www.opm.gov/.../73-776.pdf" },
  "reviewed": "2026-12-04",
  "reviewer": "Your name",
  "note": "\"Separately, your in-network prescription drug out-of-pocket maximum is $2,000 for Self Only.\""
}
```

It applies to every enrollment type. `mode` is `combined` or `separate`. If an amount itself is wrong, correct it with `amounts`. The detail view shows the citation next to the prescription maximum.

## Family deductibles and out-of-pocket maximums (`familyLimits`)

For Self Plus One and Self and Family, the engine assumes each deductible and out-of-pocket maximum is **embedded**: no one person pays more than the plan's Self Only amount (methodology §3.2). When a brochure says otherwise, add an object to `familyLimits` in the same file:

```json
{
  "planId": "B6::hdhp",
  "network": "both",
  "limit": "deductible",
  "mode": "aggregate",
  "citation": { "document": "2027 CareFirst BlueChoice brochure (RI 73-718)", "page": "27", "url": "https://www.opm.gov/.../73-718.pdf" },
  "reviewed": "2026-12-03",
  "reviewer": "Your name",
  "note": "\"There is no individual deductible with family coverage.\""
}
```

| Key | Meaning |
|---|---|
| `network` | `in`, `out` or `both` |
| `limit` | `deductible`, `oopMax` or `rxOopMax` |
| `mode` | `aggregate` (only the family amount; one person may pay all of it) or `embedded` |
| `perPerson` | Optional, with `embedded` only: the brochure's per-person amount, when it differs from the plan's Self Only amount. If the Self Only amount itself is wrong, correct it with `amounts` instead. |

Typical aggregate wording: "There is no individual deductible with family coverage", "The family deductible can be satisfied by one or more family members" (with no per-person amount), or "The full Self Plus One or Self and Family deductible must be satisfied". Wording such as "$350 per person ($700 per Self Plus One or Self and Family enrollment)" or "Once an individual meets the Self Only deductible…" is embedded and needs no entry.

## Check it

```bash
python3 build.py
```

The build fails if an entry is malformed, names a plan or field that doesn't exist, or no longer matches the workbook text. When it succeeds:

- the corrected term disappears from `reports/parser-exceptions.csv`;
- `reports/overrides-applied.csv` lists it;
- the plan's detail view labels it "Corrected from brochure".

Run `scripts/ci-check.sh` and commit the override file together with the rebuilt outputs.
