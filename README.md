# FEHB Cost Comparator

[![CI](https://github.com/jarojune/FEHB-EVAL/actions/workflows/ci.yml/badge.svg)](https://github.com/jarojune/FEHB-EVAL/actions/workflows/ci.yml)

An offline, single-file web page for comparing **2027 Federal Employees Health Benefits (FEHB)** plans by estimated total yearly cost to the employee: your share of premiums, plus estimated out-of-pocket costs for the care you expect to use, minus any plan HSA or HRA contribution.

It is built from OPM's public-use plan workbooks. Everything runs in your browser; nothing you enter is sent anywhere.

> **This is an estimating aid, not an official tool.** It doesn't check provider networks or drug formularies, and the plan brochure controls if it differs from these estimates.

## Use it

Open **[`dist/fehb-2027-cost-comparator.html`](dist/fehb-2027-cost-comparator.html)** in a browser. No installation, server or internet connection is needed. (On GitHub, download the file first, then open it locally.)

1. Read the notice and tick the box to accept it.
2. **Your circumstances:** choose a state and county. If some plans cover only part of your county, a ZIP code field appears. Choose your enrollment type, rate category (default: active non-Postal employee) and how often you're paid.
3. **Expected healthcare use:** start from *Light*, *Typical* or *Heavy year* and adjust the counts for your household. For Self Plus One or Self and Family, switch on **Split use by person** to enter use for Person 1, Person 2 and everyone else. Most plans cap what one person pays toward the deductible and out-of-pocket maximum, so who uses the care can change the cost. The dollar amounts are editable assumptions. The defaults are national averages from KFF, HCCI and the Maine Bureau of Insurance. Each row shows its source, or marks the value as the author's estimate.
4. **Results:** plans are sorted by net estimate. Each row also shows:
   - **If charges are ±50%:** how much the estimate depends on the assumed prices, and whether the plan's rank changes.
   - **Light year / Heavy year:** the same plan under the preset scenarios.
   - **Worst case:** premium plus the out-of-pocket maximum, minus account money.
   - **Confidence:** whether the estimate relies on low-confidence benefit text or excludes unreadable terms.

   Click a plan name for a full breakdown with the source benefit language. Tick two or more plans to compare them side by side.
5. Export the results as CSV or JSON, print them, or copy a link that holds your scenario. The scenario is stored after `#` in the link and is never sent to a server.

## What it models (and doesn't)

| Modeled | Not modeled |
|---|---|
| Service area, including partial counties by ZIP | Provider networks, formularies |
| Employee premiums for every rate category and pay frequency | Government share, taxes |
| Deductibles, copays, coinsurance, per-day copays with caps | Visit limits per condition or time period, claim-order effects |
| Medical and separate prescription out-of-pocket maximums, per person (embedded) or per family as each brochure says | |
| Visit limits per year, "first N visits" thresholds, copay plus coinsurance, hospital deductibles | |
| HSA (full credit) and HRA (capped at costs) | Out-of-network costs, balance billing (flagged only) |
| Drug costs by category (generic, brand, specialty…) | Medicare coordination (planned) |

Details are in [`docs/calculation-methodology.md`](docs/calculation-methodology.md). The design is in [`designdoc.md`](designdoc.md).

## Build it

Requirements: Python 3.10+ with `openpyxl`, and Node 18+ for tests.

```bash
pip install -r requirements.txt
python3 build.py              # rebuild data from Data/*.xlsx, then bundle
python3 build.py --skip-data  # bundle only, using generated/fehb-2027.json
```

The build:

1. Reads the four workbooks in `Data/` (located by the filename patterns in `pipeline/config/2027.json`).
2. Validates joins and counts, repairs county FIPS codes, splits ZIP lists, and parses benefit text.
3. Applies reviewed corrections from `pipeline/overrides/<year>.json`. Each correction cites a page of the plan's brochure; see [`docs/overrides.md`](docs/overrides.md).
4. Writes `generated/fehb-2027.json`, `reports/data-validation-report.json`, `reports/parser-exceptions.csv` (terms still needing review) and `reports/overrides-applied.csv`.
5. Refuses to bundle if validation fails, including when a correction no longer matches the workbook text. Otherwise it inlines the data, JavaScript and CSS into `dist/fehb-2027-cost-comparator.html` with a hash-based Content Security Policy that blocks all network access.

### Test it

```bash
python3 -m unittest discover -s tests      # benefit-text parser
node --test tests/*.test.mjs               # engine unit tests and golden scenarios
node tests/smoke.mjs                       # browser smoke test (needs Playwright + Chromium)
```

The golden premiums in `tests/test-scenarios.json` were read directly from the workbooks, independently of the pipeline.

### Continuous integration

`.github/workflows/ci.yml` runs on every push and on pull requests to `main`. It calls `scripts/ci-check.sh`, which you can also run locally before pushing:

1. Rebuilds the data and the bundle from `Data/*.xlsx`.
2. Fails if `dist/`, `generated/` or `reports/` differ from the committed files. This catches a source change committed without rebuilding. To make the rebuild reproducible, the script reuses the committed build date through `FEHB_BUILD_DATE`.
3. Runs the parser tests, the engine and golden tests, and the browser smoke test.

Every run uploads `reports/parser-exceptions.csv` and the validation report as a `data-reports` artifact. A failed run also uploads smoke-test screenshots.

**If CI says build outputs are out of date:** run `python3 build.py` and commit the changes in `dist/`, `generated/` and `reports/`.

### A new plan year

1. Put the new workbooks in `Data/`.
2. Copy `pipeline/config/2027.json` to `<year>.json` and update the filename patterns and expected counts.
3. Run `python3 build.py --year <year>`. Then review `reports/data-validation-report.json` and `reports/parser-exceptions.csv`, and update the golden tests.
4. Start a new `pipeline/overrides/<year>.json`. Corrections don't carry over between years, because brochures change.

## Project layout

```
Data/                 source workbooks (OPM public-use files)
pipeline/             Python: workbook reader, validation, benefit parser, per-year config
pipeline/overrides/   reviewed, cited corrections to individual benefit terms
src/                  engine.js (pure calculations), assumptions.js, app.js (UI), template.html, styles.css
generated/            normalized data JSON (build output, committed)
reports/              validation report and parser exceptions (build output, committed)
dist/                 the standalone HTML application (build output, committed)
tests/                parser, engine, golden and browser smoke tests
scripts/ci-check.sh   rebuild + up-to-date check + all tests (used by CI)
.github/workflows/    GitHub Actions CI
docs/                 calculation methodology, how to write overrides
designdoc.md          design document
designdoc-review.md   design review that informed v1.1
```

## Hosting later

The calculation engine has no browser dependencies, and the page needs nothing from a server. To host it, serve the `dist/` file as-is, or serve `src/` files with the data JSON as static assets and move the Content Security Policy to a response header. Share links keep working because the scenario lives in the URL fragment.

## Privacy

No accounts, cookies, analytics or network requests. Scenarios stay in memory unless you click **Save on this device**, which uses browser storage, and **Clear locally saved data** removes them.
