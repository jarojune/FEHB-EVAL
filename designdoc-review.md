# Review of `designdoc.md` (v1.0)

**Reviewed:** December 3, 2026
**Method:** I read the design doc and checked its claims against the four workbooks in `Data/`, using pandas with every column read as a string.

## Summary

The doc is in good shape. The scope is disciplined, the privacy and offline stance is clear, and it says plainly that it won't claim more precision than the data supports. The counts it gives are correct: 118 plan options, 354 plan-key rows, 6,018 rate rows, 9,822 service-area rows, and 236 benefit rows. All four files join cleanly on `planCode + normalized option name`. Every rate row turns into a plan-key enrollment code, with no orphans and no duplicate rate keys.

The biggest gaps come from how the data is actually shaped, which the doc doesn't yet reflect:

1. ZIP codes are needed to decide which plans serve a partial county. The doc treats ZIP as optional.
2. Drug tiers mean different things in different plans. Asking the user for fills by tier number will give wrong answers.
3. HDHP and CDHP plans need different default deductible rules.
4. When Medicare is primary, the plan uses a whole separate set of benefit columns. Medicare is more than a reimbursement line.
5. The architecture should keep the data and the app separate, so moving to a hosted site later costs very little.

Details follow, ordered by impact.

---

## 1. Data findings that change the design

### 1.1 Service area (affects §5.4, §10.1, §11, §14.1)

| Finding | Evidence | Recommendation |
|---|---|---|
| **ZIP codes appear only when a county is partly covered** (`Countywide = N`). | 148 rows. Each row's `ZIP code` cell holds a comma-separated list, for example `"71326,71334,71377"`. | Treat ZIP as **conditionally required**. Ask for a ZIP only when the selected county has at least one partial-county plan. Without a ZIP, show those plans as *"May be available — enter ZIP to confirm"* rather than leaving them out silently. Split the lists during the build. |
| **About 1,150 FIPS codes have lost their leading zero.** | FIPS lengths are 8,462 with 5 digits and 1,151 with 4 digits (for example, Kern County, CA is `6029`). | Zero-pad FIPS codes to 5 digits during the build, then check that the first two digits match the state. "Preserve leading zeros" (§17.1) isn't enough, because they're already missing in the source. |
| **Missing values come in several forms.** | `Statewide` is `" "` (a space) on the 17 nationwide rows. `Countywide` is empty on 209 statewide or nationwide rows. | Trim every value. Read `Y`/`N`/blank as a three-state value. |
| **There's no complete county list.** | The file lists only counties where some plan restricts by county. A county served only by nationwide or statewide plans never appears. | Include a versioned Census county list (state, FIPS, name) to fill the county dropdown. Otherwise users in those counties can't select their location. This is separate from the ZIP-to-county crosswalk that §11 rules out. |
| 56 state codes appear in the file. | Territories and DC are included. | Label the dropdown "State or territory". |

Suggested replacement for the rule in §11:

```text
eligible =
     nationwide
  OR (state matches AND statewide)
  OR (county FIPS matches AND countywide)
  OR (county FIPS matches AND NOT countywide AND ZIP in zipList)
availability = "unknown" when county matches, the county isn't fully covered, and no ZIP was given
```

### 1.2 Rates (affects §5.3, §6.2, §8.2)

- **§6.2 should be definite.** The rates `Enrollment Code` column is *always* a single character from `1` to `6`, and `planCode + suffix` always matches exactly one plan-key code. Plan codes that have two options use 1–3 for one option and 4–6 for the other. State this, and make the build fail if it ever stops being true.
- **Don't join on `Plan Code Option Type`.** It isn't clean: it has trailing spaces (`"High Option "`, `"Basic  "`) and plan-specific labels. Use it only as display metadata, or don't use it.
- **`Government Pays` is empty for every Former Spouse and TCC row.** That's expected, because the enrollee pays the full premium. Display it as $0 or "—", not as missing data.
- **"NP Active" means non-Postal.** Say explicitly that Postal employees and annuitants now enroll through PSHB and are out of scope. Use plain-language names in the UI, such as "Active employee (non-Postal)" and "Retiree (annuitant)".
- **Annual premium:** the biweekly and every-four-weeks rows multiply out to the same annual total. Even so, show premiums per period **and** per year, and note that the number of pay periods in a year can vary. Consider reading the periods per year from a constant labeled with the calendar year.

### 1.3 Benefits (affects §9, §10.2, §12)

| Finding | Evidence | Recommendation |
|---|---|---|
| **Tier numbers aren't consistent between plans.** | `Tier 3` is "Non-Preferred Brand" in some plans, "Preferred Brand" in others, and "Non-Preferred Drugs" in others. `Tier 5` might be Specialty, Preferred Specialty, or Injectable. The label and the cost share are combined in one string (`"Preferred Generic - $10 Copayment"`). | Split each value into `{tierLabel, costShare}`. Map `tierLabel` to a fixed set of **drug categories**: generic, preferred brand, non-preferred brand, specialty, and preventive (tier 0). Ask the user for fills **per category**, not per tier number. Add a check during the build that every label maps to a category. |
| **Coinsurance on drugs needs a drug price.** | Many tiers are coinsurance, for example `Specialty Tier - 50% Coinsurance`. | Add an editable default cost per fill for each drug category, like the allowed-charge assumptions in §10.3. Specialty drugs will often dominate the total. |
| **"Member Pays All Charges" usually means the plan has no out-of-network benefit.** | 57 of 61 out-of-network HMO records say this for primary care visits. | Base the network scenario on `Network Type`. For an HMO or EPO, set the out-of-network scenario to "No out-of-network coverage" instead of calculating member-pays-all costs. Offer out-of-network modeling mainly for PPO and POS plans. |
| **The additional-details text signals balance billing.** | "…and any difference between our allowance and the billed amount" | Detect this phrase and add a flag to the result: "Balance billing may apply". This makes the §21 notice concrete for each plan. |
| **"Not applicable", "None", and `$0` mean different things.** | Self deductible: 72 "Not applicable", 44 "None", 9 `$0`. *(Correction: the review first called the 44 "blank". The cells say "None", which pandas reads as missing by default.)* | Keep the three apart in the data model (for example, `value: null` together with `status: "na" | "missing" | "zero"`). §8.3 currently has no way to express this. |
| **Account contribution units are unclear for at least one plan.** | Plan KX HDHP lists $42.43 for Self and $102.45 for Self Plus One. These look like monthly amounts, while the other plans list annual amounts. *(Follow-up: the source's net deductible, $2,000 − $42.43, treats the figure as annual, so it is used as given and flagged.)* | Flag any contribution under about $200 for manual review, and keep an override table for known cases. |
| **Deductible details are embedded in text.** | One HDHP's primary care value is `$0 Copayment` with details `"$1,750/$3,500 Calendar Year Deductible"`. | Write a test for this kind of text. Don't treat `$0` as free when the details mention a deductible. |
| **Rx out-of-pocket maximum is blank for 191 of 236 records.** | — | Blank usually means the drug maximum is combined with the medical maximum. The model should default to "combined" and record that assumption. The doc already avoids adding the two, which is right. |

### 1.4 HDHP and CDHP deductible defaults (affects §8.3 and §12.5)

§8.3 sets `deductibleApplies: "unknown"` for every term. For HDHPs and CDHPs that would usually produce answers that are far too low, because the deductible applies to nearly everything except preventive care. Recommended defaults:

- **HDHP:** the deductible applies to every non-preventive service, prescriptions included, unless the text says otherwise.
- **CDHP:** the account pays first, then the deductible applies, then coinsurance.
- **Traditional plans:** use the text as written. If it's ambiguous, show the cost as a range: deductible applies versus deductible waived.

Use the `Plan Option Type` column (Traditional, CDHP, HDHP) to choose the default. Show the default as an assumption the user can change.

### 1.5 Medicare is more than a reimbursement line (affects §10.1, §12.8)

The benefits file has a **separate set of columns** for members whose primary coverage is Medicare. There are columns for Parts A & B (deductible waiver, out-of-pocket maximum, primary care, specialist, inpatient, outpatient, Part B reimbursement, Part B requirement) and for Part C. There are also PDP and MAPD reimbursement columns. Recommendations:

- If the user picks "Medicare A & B primary", **switch the benefit column set** and apply the deductible waivers. Services with no Medicare-specific column fall back to the standard column, and that fallback should show low confidence.
- Parse `Part B Premium Reimbursement` text such as `"$1,000 Maximum"` or `"No"`, and show the `Requirement for Part B Reimbursement` text next to the result.
- Consider an optional line for the user's **own Part B premium**. Without it, comparing "FEHB alone" with "FEHB plus Part B" isn't meaningful.
- Since this is the most complex part, it's reasonable to put Medicare in a later phase. The phase plan in §22 already does that.

### 1.6 Areas of the data the doc doesn't mention

The workbook also covers preventive care, chiropractic, acupuncture, ABA, infertility services (four columns), hearing aids, dental, vision, eyeglasses, hospice, home health, diabetes education, and chronic-disease programs. Recommendations:

- Add **preventive care** to the default services, at $0 in-network in most plans, so the low-use scenarios make sense.
- Show the remaining services in the plan detail view as **coverage information that doesn't affect the cost estimate**, such as "Covers IVF: yes" or "Adult dental: $X". Infertility, ABA, and hearing aids often decide which plan a family picks.

---

## 2. Cost model

1. **Show a range of scenarios, not one point estimate.** The best output for comparing plans is a small table for each plan: low-use, typical, and high-use years, plus the worst-case maximum. It's more useful and easier to defend than one number driven by allowed-charge guesses. Calculate all three every time and rank by whichever one the user picks.
2. **Run a sensitivity check.** For each plan, report how much its total changes if allowed charges vary by ±50%. A plan whose rank flips under that change gets "Comparison requires assumptions" (§13). This makes the confidence grouping something you can measure.
3. **Treat HSA and HRA money differently.** HSA money belongs to the member and carries over, so the full contribution is worth something even if it isn't spent. HRA money can only be used for covered costs. §12.7 caps the credit at modeled spending, which suits an HRA but undervalues an HSA. Recommendation: credit the full HSA contribution and label it, and cap the HRA credit.
4. **Model the household as one total for now, and say so.** For Self Plus One and Self & Family, utilization is entered as household totals and an aggregate deductible is assumed. Embedded (per-person) deductibles and out-of-pocket maximums can wait until later. Name this explicitly as a simplification of the MVP.
5. **Use fixed precedence for deductible and out-of-pocket.** Write the per-service order as pseudocode in Appendix A: account → deductible → copay/coinsurance → OOP cap. Two developers following the current text could build different engines.
6. **Allowed-charge defaults need a source.** Coinsurance results mostly depend on them. Ship one default table with a cited source and date. It could be built from public national-average data, or it could be "author's illustrative values". Show it in the methodology doc.

---

## 3. Architecture for a future hosted version

The single-file build is a good starting point. A few choices now would make hosting cheap later:

- **Separate the layers in source; combine only when building.** Keep `data.json`, `engine.js` (pure functions with no DOM access), and `ui.js` as separate source files. The build combines them into one HTML file for offline use, or produces static files for hosting. The engine stays the same either way.
- **Write the engine in JavaScript and test it with Node.** The doc puts parsing in Python (fine) and calculation in JavaScript. Run the golden scenarios (§17.3) in Node against `engine.js`, so the code under test is the code that ships. Store expected results in `test-scenarios.json` so Python, Node, and browser tests all use the same data.
- **Make the pipeline work for any year.** Pick input files by year and type, not by hardcoded filenames, and validate against a schema instead of fixed counts. Keep counts such as 118 in a per-year config. The data dates are already part of the filenames (`_12022026`), and the 2028 files will arrive in about a year.
- **Share scenarios through the URL.** When the app is hosted, store the scenario in the URL fragment (`#s=<base64 json>`). The fragment is never sent to the server, so this keeps the privacy model while letting people share and bookmark scenarios. It also works from `file://` now.
- **CSP:** a single-file app needs `'unsafe-inline'` or hashes. Generate a hash-based CSP during the build (`script-src 'sha256-…'`, `default-src 'none'`, `connect-src 'none'`). When hosted, move the CSP to a response header.
- **Size budget:** the normalized data should compress to well under 1 MB. Set a size budget and test it in CI.
- **Accessibility:** if the hosted version will be public, especially if federal employees or agencies use it, aim for WCAG 2.2 AA and Section 508 now instead of retrofitting.

---

## 4. Smaller corrections and edits

- **§1 and the title:** add the list of what's out of scope for good: PSHB (Postal), FEDVIP dental and vision, FSAFEDS, and tax effects.
- **§5.3:** the frequency labels in the source are `Biweekly`, `Every Four weeks`, `Monthly`, and `Semi-Monthly`. The column is named `Biweekly/Monthly`. Document these exact strings, because the join depends on them.
- **§6.1:** normalization works today. Note that `Plan Code Option Type` in the rates file would *not* normalize to the same keys, which is why rates join by enrollment code.
- **§6.3:** add the actual numbers: 82 plan codes, 118 options, network types (HMO 75, PPO 30, HMO/POS 11, EPO 2 options), and option types (Traditional 100, CDHP 9, HDHP 9).
- **§8.1:** the example ID `10::standardoption` uses a made-up code. Use real ones (for example, `EP::aetnahealthfundcdhp`) so the example also works as a test case.
- **§9.1:** add `copay_plus_coinsurance`, `copay_after_deductible`, and `per_day_copay_with_cap` as first-class types. They come up often enough in inpatient benefits to deserve them.
- **§12.10:** maximum exposure should subtract **HRA** credits only up to the out-of-pocket maximum. An HSA credit can be subtracted in full, as described in §2.3.
- **§13:** add "Fewest unknowns" and "Worst case" as the obvious second and third sort options.
- **§14:** add a **"Why this plan costs this much"** waterfall: premium + deductible + copays + coinsurance − account = total. It makes acceptance criterion 8 visible to users.
- **§17:** add tests for FIPS zero-padding, ZIP-list splitting, tier-label mapping, and the HDHP default for whether the deductible applies.
- **§22:** move the tier-label mapping and the service-area ZIP handling into Phase 1. Both are data-pipeline work, and Phase 2 depends on them.

---

## 5. Open questions for the author

1. Who is the main user: active employees during Open Season, retirees, or both? The answer decides whether Medicare belongs in the MVP.
2. Should results reflect **only the employee's cost** (the current design), or also show the government share for context?
3. Is it acceptable to ship a third-party allowed-charge default table, or should every default be the author's own clearly labeled illustrative value?
4. For the hosted version, will it need to support more than one plan year at once, for example comparing a 2027 plan to the current 2026 plan?
