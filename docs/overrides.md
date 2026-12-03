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
| `planId`, `network`, `field` | Copy them from `reports/parser-exceptions.csv`. `network` is `in` or `out`. `field` is the workbook column, such as `Urgent Care`, or `Rx <category>`, where the category is `preventive`, `generic`, `preferredBrand`, `nonPreferred` or `specialty`. |
| `expect` | The workbook's `raw` and `details` text, copied exactly from the exceptions report. If OPM later changes that text, the build stops and asks you to review the entry again. |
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

## Check it

```bash
python3 build.py
```

The build fails if an entry is malformed, names a plan or field that doesn't exist, or no longer matches the workbook text. When it succeeds:

- the corrected term disappears from `reports/parser-exceptions.csv`;
- `reports/overrides-applied.csv` lists it;
- the plan's detail view labels it "Corrected from brochure".

Run `scripts/ci-check.sh` and commit the override file together with the rebuilt outputs.
