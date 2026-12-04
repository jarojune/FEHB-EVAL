# Calculation Methodology

**Methodology version:** 1.7.0 · **Engine:** `src/engine.js` 1.4.1 · **Assumptions:** `src/assumptions.js` 2027.3

This document states exactly how the comparator turns source data and user inputs into numbers. Section numbers in brackets refer to `designdoc.md`.

## 1. What is estimated

For each plan option available at the user's location:

```text
Net estimate = annual employee premium
             + estimated in-network medical cost
             + estimated in-network prescription cost
             − HSA contribution
             − HRA credit
```

The government share of premiums, taxes, out-of-network care, balance billing and Medicare coordination are not included.

## 2. Premium [§12.1]

`employee share per period × periods per year` for the selected enrollment type, rate category and frequency (Biweekly 26, Every Four weeks 13, Semi-Monthly 24, Monthly 12). The per-period amount comes from the rates workbook row whose `Plan Code + Enrollment Code` equals the plan-key enrollment code.

## 3. Medical and drug cost [§12.2–12.6]

Services are processed in a fixed order (preventive, primary care, specialist, urgent care, ER, lab tests, X-rays and ultrasounds, CT/MRI/PET, PT, OT, speech, chiropractic, mental-health visit, mental-health stay, outpatient surgery, hospital admission, childbirth, DME), then drug categories (preventive, generic, preferred brand, non-preferred, specialty). Each unit is calculated separately, so the deductible and out-of-pocket maximum fill in that order.

| Benefit type | Member cost per unit |
|---|---|
| Copay | deductible portion + min(copay, remaining charge). Per-day copays multiply by days per stay, capped at the stated per-admission maximum. |
| Coinsurance | deductible portion + rate × remaining charge, raised to any per-unit minimum (but never above the remaining charge) and lowered to any per-unit maximum. Minimums and maximums, such as "40% or $75, whichever is greater" or "30% ($160 maximum)", come only from reviewed overrides (§7.1). |
| Member pays nothing | $0 |
| Member pays all charges | full allowed charge; treated as not covered and **not** counted toward the OOP maximum |
| Not applicable / unresolved | not calculated; listed as unresolved; plan grouped "Insufficient data" |

### 3.1 Visit limits, thresholds and combined cost shares

| Rule | Example source text | Treatment |
|---|---|---|
| Visit limit | "60 visits per person, per calendar year for physical or occupational therapy" | Units beyond the limit are not covered: the member pays the full allowed charge, and it does not count toward the OOP maximum. A limit described as combined is shared by the therapies it names, or by physical, occupational and speech therapy if it names none. |
| Threshold | "$10 copay … 30% of the Plan allowance, plus deductible, for the 11th and subsequent visits"; "5 for Free; then 25% after deductible"; "first four visits then 30% coinsurance" | The first N units use the base cost share; later units use the second cost share, with its own deductible rule. When two or more office-visit services (primary care, specialist, urgent care, mental health visit) give the same threshold text, they share one count, as the FEP Blue Focus and HealthPartners brochures describe. A threshold listed for preventive care is ignored, because preventive care keeps its stated cost share. |
| Copay plus coinsurance | "20% Coinsurance ($200/day, up to 5 days)" | The copay is paid first (per day, capped); coinsurance applies to the rest of the charge. |
| Separate hospital deductible | "$500 annual hospital deductible for inpatient & outpatient combined, then 20% coinsurance" | One household pool per year, used across all services that name it, paid before the cost share. It counts toward the OOP maximum. |
| Per-day copay for N days | "$250/Day for up to 4 days" | Per-day copay capped at amount × N per stay. |
| Lab tests vs X-rays | "$15 for x-rays; $0 for labs"; "$20 for X-rays" next to a $10 copay; "($10 copay for lab)" next to 20% coinsurance | OPM gives one value for lab tests, X-rays and ultrasounds. The estimate has separate *Lab test* and *X-ray or ultrasound* services. When the details price one of them differently, that one gets the stated amount and the other keeps the main value; otherwise both use the main value. Brochure corrections can target either service (`service` in `docs/overrides.md`). |

Limits and thresholds in the source are per person. With household counts, the engine assumes use is spread evenly over 1, 2 or 3 people (Self, Self Plus One, Self & Family; the same factors that scale the presets). A limit of 20 visits therefore becomes 60 for a family. When this assumption changes a result, it is listed among the estimate's assumptions. With use split by person (§3.2), each person has their own count. Limits that apply per condition, per time period, or separately to habilitative and rehabilitative care are noted but not enforced.

Composite services split the allowed charge: outpatient surgery 70 % facility / 30 % surgeon; hospital admission 80 % facility / 20 % surgeon; childbirth 60 % facility / 40 % professional.

### Deductible applicability (in priority order)

1. The source text says the deductible applies → applies.
2. The source text says no deductible / deductible waived → does not apply.
3. Preventive care or preventive drugs → does not apply.
4. HDHP or CDHP plan → applies.
5. Traditional plan, prescription → does not apply.
6. Traditional plan, coinsurance → applies.
7. Traditional plan, copay → does not apply.

Rules 3–7 are assumptions and are listed in each plan's breakdown. How the deductible applies to each person in a Self Plus One or Self & Family enrollment is in §3.2.

### Out-of-pocket maximum

The enrollment-type in-network OOP maximum caps covered spending (per person as in §3.2). The prescription maximum is treated as **combined** with the medical maximum when it is blank, equal to the medical maximum, or described as combined/included; otherwise as a **separate** accumulator (flagged low confidence). A reviewed brochure rule (`rxOopModes`, docs/overrides.md) replaces the inference. In 2027 rules cover 8 plan options: Calvo's SelectCare High and Standard (B4), TakeCare High, Standard and HDHP (JK, KX) and Capital Health Plan High (EA) have separate prescription maximums, even where the amounts equal the medical ones. Baylor Scott & White Standard (A8, P8) has one combined maximum of $6,000 Self Only; the workbook lists the Basic Option's $7,000 medical maximum for it, corrected under `amounts`. With no OOP maximum, spending is uncapped and the worst case is "Not bounded by available data".

### 3.2 Per-person (embedded) deductibles and out-of-pocket maximums

For Self Plus One and Self & Family, the workbook gives only the family amount. Plan brochures say how it applies to each person:

| Rule | Meaning | Used for |
|---|---|---|
| **Embedded** (default) | Each person's spending stops at a per-person amount; the household's stops at the family amount, whichever comes first. The per-person amount is the plan's Self Only amount. | Every deductible and out-of-pocket maximum without a brochure entry. Most brochures say so in words like "$350 per person ($700 per Self Plus One or Self and Family enrollment)". The Affordable Care Act also requires the out-of-pocket maximum to be embedded. |
| **Aggregate** | Only the family amount: one person may have to meet all of it. | Plans whose brochure says so (below). |
| **Embedded at another amount** | As embedded, with the brochure's per-person amount. | Plans whose brochure gives a per-person amount different from the workbook's Self Only amount. |

Brochure rules are recorded in `familyLimits` in `pipeline/overrides/<year>.json`, each with its brochure page, and shown in the plan's detail view. 2027 entries:

| Plan | Limit | Rule | Brochure |
|---|---|---|---|
| CareFirst BlueChoice HDHP (B6) | Deductible | Aggregate: "There is no individual deductible with family coverage." | RI 73-718, page 27 |
| GEHA HDHP (34) | Deductible | Aggregate: "The Self Plus One or the Self and Family deductible can be satisfied by one or more family members." | RI 71-014, page 46 |
| SelectHealth HDHP (WX) | Deductible | Aggregate: "The family deductible can be satisfied by one or more family members." | RI 73-865, page 88 |
| UnitedHealthcare HDHP (V4) | Deductible | Aggregate: "The full Self plus One or Self and Family deductible must be satisfied …" | RI 73-891, page 22 |
| APWU Consumer Driven Option (47) | Deductible | Aggregate: benefits begin after the family's combined expenses reach the family amount. | RI 71-004, page 89 |

FEP Standard Option, FEP Blue Focus and Baylor Scott & White (Standard and Basic) say that under Self Plus One "both family members must meet the individual deductible". With a family amount of twice the Self amount, that is the same as embedded. Aetna's HealthFund plans and UPMC's HDHP say one person who meets the Self Only amount is covered, which is also embedded. Kaiser Permanente Washington's HDHP brochure gives both $1,650 and $1,750 as the per-person deductible (page 170). The default, the $1,750 Self Only amount, is used; the two differ only when one person's spending falls between them.

**Household counts (the default).** The engine keeps one household accumulator and assumes use is spread evenly over 1, 2 or 3 people, so a per-person limit becomes that many times the per-person amount, but never more than the family amount. With an even spread, no one person reaches a per-person limit before the household reaches the family amount, so household counts give the same result as before per-person limits were modeled. When spending passes a per-person amount, the estimate says that concentrated use could cost less and suggests splitting by person.

**Split by person.** For Self Plus One and Self & Family the user can enter use for Person 1, Person 2 and (Self & Family) everyone else together. No names or other details are asked. Each person then has their own deductible, out-of-pocket and visit-limit counts, within the family amounts. Services are processed in the order of §3; within a service, Person 1 comes first. "Everyone else" is treated as one person, which can overstate costs if that use is spread over several people; the estimate notes this. Presets either spread their household counts evenly (remainders to Person 1, then Person 2) or put them all on Person 1. The light- and heavy-year columns always use household counts. The detail view shows each person's spending toward the deductible and out-of-pocket maximum.

## 4. Plan accounts [§12.7]

- **HSA:** the full annual plan contribution is subtracted. It is the member's money and carries over whether or not it is spent.
- **HRA:** subtracted up to the modeled medical + drug cost, because it can only reimburse covered costs.
- Net deductible values in the source are displayed but never subtracted.

## 5. Worst case [§12.10]

`premium + medical OOP max (+ separate Rx OOP max) − HSA − min(HRA, OOP total)`.

## 6. Sensitivity and presets [§13]

- **Range:** the net estimate recalculated with every allowed charge and drug cost multiplied by 0.5 and by 1.5. The plan's rank under each is shown ("Rank steady" or "Rank #a–#b").
- **Light / heavy year:** the presets in `src/assumptions.js` (lab tests and X-rays: light 1 and 0, typical 3 and 1, heavy 10 and 2), defined per person and multiplied by 1, 2 or 3 for Self, Self Plus One and Self & Family, except ER visits, surgeries, admissions, births and inpatient mental-health stays.

## 7. Confidence groups

| Group | Rule |
|---|---|
| Higher confidence | no unresolved or low-confidence items |
| Relies on assumptions | any low-confidence benefit term, inferred Rx OOP relationship, or flagged account contribution |
| Insufficient data to rank | any unresolved item used by the scenario |

An unresolved item's cost is left out of the total, so the total of an "Insufficient data" plan is a floor, not an estimate. These plans are not ranked: ranks and rank ranges count only the other plans. The results list them after the ranked plans whenever it is sorted by a cost column, shows their total as "$X+" with "Not ranked", marks the plan name, and puts a warning above the table naming the services with no usable benefit. For 2027, every plan option has a reviewed cost for each in-network service and drug category, so this happens only if the source data changes.

### 7.1 Reviewed corrections (overrides)

Some workbook entries are wrong or incomplete compared with the plan brochure. For example, a plan may list its specialty drug tier as "Not applicable" while its brochure gives a specialty cost share. Such terms are corrected in `pipeline/overrides/<year>.json`, one entry per term. Each entry gives:

- the source text it was written against;
- the corrected term;
- the brochure and page that support it;
- the review date and a note.

The same file corrects deductibles, out-of-pocket maximums and account amounts that the workbook gives wrongly (`amounts`). For 2027, Medical Mutual of Ohio Basic's Self Only out-of-pocket maximum is $6,500 (brochure RI 73-017, page 23); the workbook lists $6,000, the Standard Option's amount. The corrected amount is also the per-person limit for its Self Plus One and Self and Family enrollments (§3.2).

When a brochure's rule can't be expressed exactly, the correction uses the nearest form the engine supports and its note says how. For example, SAMBA charges a $250 copay per confinement, nothing for room and board and 15% (High) or 20% (Standard) of other hospital charges, and splits a flat-rate bill 30% room and board, 70% other. The correction is the $250 copay plus 10.5% or 14% of the rest of the charge.

Drug corrections follow these rules:

- When the workbook lists no tier for a drug category, a correction can supply one; its expected source text is then empty. In 2027, 11 plan options had no usable specialty tier and 3 had no non-preferred tier.
- The specialty category is a preferred specialty drug. When a brochure charges specialty drugs the tier's own cost share, the correction uses the preferred brand-name tier and its note lists the others (UnitedHealthcare and M.D. IPA: $150 of $25, $150, $350 or $500; Health Plan of Nevada: $35).
- A closed formulary covers no drug that is off the formulary unless a medical exception is approved, so a non-preferred fill costs its full price, which does not count toward the out-of-pocket maximum (Aetna Saver and Aetna Advantage).
- A separate prescription deductible is modeled at its Self Only amount for every enrollment type (Aetna Advantage, $1,000).

A separate facility or hospital deductible is paid before the coinsurance of every term that shares it, and is likewise modeled at its Self Only amount. For example, CareFirst Standard BlueChoice and Blue Value Plus charge a $250 facility deductible before their hospital admission and maternity hospital coinsurance. When a workbook lists the same facility copay for the hospital and the surgeon, the brochure decides which one charges it (Western Health Advantage: the $500 per admission is the facility's; surgeons cost nothing).

A visit limit stated per condition (for example Kaiser Washington's 60 combined therapy visits per condition per year, or Kaiser Mid-Atlantic's 30 per therapy) is applied per person per year, since the estimate has no conditions; a person treated for two conditions may have more covered visits. A limit stated as a time window (Capital Health Plan covers therapy for the 62 consecutive days after it begins) is noted but not applied.

Childbirth (§8.2) is one unit covering prenatal care through delivery: the facility share is the hospital stay and the professional share is prenatal care plus the delivery. Maternity corrections follow these rules:

- A copay per prenatal visit with a maximum per pregnancy uses the maximum, because a routine pregnancy has more visits than it takes to reach it (Presbyterian High $150, Standard $300).
- Postpartum visits after the first are not modeled; the note gives their copay.
- When the maternity benefit sends hospital care to the inpatient hospital benefit (Section 5(c)), the facility share uses that benefit (for example Medical Mutual of Ohio Standard $650 per admission, QualChoice $100 or $200 per day).
- A waiver that depends on the hospital, such as Blue Cross Basic's "waived at a Blue Distinction Center for Maternity", is not assumed. A waiver that only needs the member to enroll in a free program, such as Triple-S's Maternal Program, is assumed and the note says so.

**Site of service.** When a plan charges less at an ambulatory surgery center, free-standing surgical facility or free-standing imaging center than at a hospital, or less when a professional provider bills than when a hospital bills, the estimate uses the lower-cost site, because members can usually choose it. The note gives the hospital price. In 2027 this applies to outpatient surgery at Kaiser Colorado (65, N4), M.D. IPA (JP), UnitedHealthcare (LR, AS) and CareFirst (B6, 2G), and to imaging at Compass Rose (42) and Blue Cross Basic (11). The allowed charges are national averages across sites, so hospital outpatient prices, which are often higher, are not reflected either. A surgeon or facility charge that applies wherever an outpatient surgery is done (for example Kaiser Hawaii's 20% for physician services in an outpatient hospital or surgery center) is not a site choice and is always applied.

The build applies a correction only if the workbook text still matches exactly; otherwise the build fails, so a stale correction is never used. A corrected term counts as high confidence. In the detail view it is labeled "Corrected from brochure", with its citation. `reports/overrides-applied.csv` lists every correction applied. How to write one is in `docs/overrides.md`.

## 8. Default assumptions

Every default is an editable assumption. Each one carries a `basis` in `src/assumptions.js`:

- **Cited:** a published national average for people with employer coverage, converted to 2025 dollars.
- **Derived:** set from a cited value, as explained in the table.
- **Author:** the tool author's estimate, because no usable published average was found.

The page shows the basis under each service, and lists the sources below the tables. A test (`tests/engine.test.mjs`, "assumptions: every default has a basis…") fails if any default lacks a basis or if a cited value no longer matches its source figure times the adjustment.

### 8.1 Price adjustment

Medical prices are converted to 2025 dollars with the BLS CPI-U Medical care services index for the U.S. city average (series CUUR0000SAM2). The annual averages, read from FRED and matched against the BLS API for 2024 and 2025, are:

| Year | 2018 | 2021 | 2022 | 2023 | 2025 |
|---|---:|---:|---:|---:|---:|
| Index | 517.805 | 573.096 | 597.710 | 595.636 | 632.777 |
| Factor to 2025 | 1.2220 | | 1.0587 | 1.0624 | 1.0000 |

The factor is the 2025 value divided by the value for the source's data year. For a multi-year source (2021–2023), the divisor is the average of those years (588.814, factor 1.0747). Results are rounded to whole dollars.

Drug costs are converted with the BLS CPI-U Medical care commodities index (series CUUR0000SAM1): 2023 = 404.309, 2024 = 412.836, 2025 = 416.730, so the 2023 factor is 1.0307. This index covers prescription drugs plus over-the-counter drugs and medical supplies. The CPI-U Prescription drugs series (CUUR0000SEMF01) is no longer available on FRED, so this index is the closest substitute.

### 8.2 Medical services

| Service | Unit | Default | Basis | Source figure | Data year |
|---|---|---:|---|---|---|
| Preventive care visit | visit | $300 | Author | Usually $0 in-network, so it rarely matters | |
| Primary care visit | visit | $110 | Cited: KFF 2020 | $89.79, established-patient office visit, level 3 (most common) | 2018 |
| Specialist visit | visit | $162 | Cited: KFF 2020 | $132.81, office visit level 4 (choosing level 4 is the author's judgment) | 2018 |
| Urgent care visit | visit | $233 | Cited: HCCI 2026a | $220 | 2022 |
| Emergency room visit | visit | $2,388 | Cited: HCCI 2026a | $2,256 | 2022 |
| Lab test | test | $33 | Cited: HCCI 2024 | $31.31 average payment per test (close to $6.2 billion for 198 million lab tests) | 2022 |
| X-ray or ultrasound | test | $318 | Cited: HCCI 2026b | "Just under $300" for a standard X-ray; the article gives no exact figure and no ultrasound price, so $300 is used | 2022 |
| CT, MRI or PET scan | scan | $1,522 | Cited: HCCI 2026b | $1,438 for a CT scan (MRI: $1,959) | 2022 |
| Physical therapy visit | visit | $156 | Cited: HealthPrices.org | $156, not adjusted because the data year isn't stated | ? |
| Occupational / speech therapy visit | visit | $156 | Derived | Same as physical therapy | |
| Chiropractic visit | visit | $75 | Author | | |
| Mental health or substance use visit | visit | $150 | Author | | |
| Mental health or substance use inpatient stay | stay | $16,891 | Cited: KFF 2026 | $15,900 mean mental health admission (substance use: $15,500) | 2023 |
| Outpatient surgery | surgery | $9,281 | Cited: KFF 2020 | $7,595 outpatient meniscus repair, a stand-in for a typical procedure | 2018 |
| Hospital admission with surgery | admission | $57,857 | Cited: KFF 2020 | $47,345 average surgical admission, professional services included | 2018 |
| Childbirth (prenatal care through delivery) | birth | $21,940 | Cited: KFF 2025 | $20,416 for pregnancy, childbirth and postpartum care, newborn excluded | 2021–2023 |
| Durable medical equipment | item | $500 | Author | | |

These are means, which large claims pull up, so a typical single claim often costs less. Prices also vary widely by area. For example, KFF found knee or hip replacement averaged $25,044 in the Baltimore area and $56,739 in the New York City area.

### 8.3 Days per stay and component splits

| Service | Days | Basis |
|---|---:|---|
| Mental health or substance use inpatient stay | 6 | Cited: KFF 2026, median length of stay |
| Hospital admission with surgery | 3 | Author |
| Childbirth | 2 | Author: a typical uncomplicated vaginal delivery |

The facility/professional splits stay as the author's estimates: outpatient surgery 70/30, admission with surgery 80/20, childbirth 60/40. None of the sources breaks its figures down this way. The splits matter only for plans that charge facility and professional services differently. They are defined in `COMPONENT_SHARES` in `src/engine.js` and must match `SERVICE_COLUMNS` in `pipeline/build_data.py`.

### 8.4 Prescription drugs

| Drug category | Cost per 30-day fill | Basis |
|---|---:|---|
| Preventive | $29 | Derived: same as a generic fill (most preventive-list drugs are generics) |
| Generic | $29 | Cited: Maine BOI 2025, $27.92 (2023) × 1.0307 |
| Preferred brand | $513 | Cited: Maine BOI 2025, $497.24 (2023) × 1.0307 |
| Non-preferred | $513 | Derived: same as brand. The source doesn't split preferred and non-preferred. |
| Specialty | $6,258 | Cited: Maine BOI 2025, $6,071.26 (2023) × 1.0307 |

The source reports, for each drug type, the number of 30-day prescriptions and the gross cost, for seven commercial carriers in Maine in plan year 2023. Each default is gross cost divided by prescriptions. Gross cost is used rather than net cost (after manufacturer rebates; the report's headline figures are $27, $327 and $4,431) because pharmacy coinsurance applies to the price before rebates. These figures come from a single state.

### 8.5 Sources

- **KFF 2020:** McDermott, Hudman, Cotliar, Claxton, Cox and Rae, "How costly are common health services in the United States?", Peterson-KFF Health System Tracker, November 4, 2020. IBM MarketScan, large employer plans, 2018. <https://www.healthsystemtracker.org/chart-collection/how-costly-are-common-health-services-in-the-united-states/>. The office-visit figures by level come from the chart's embedded data.
- **KFF 2026:** "Cost and utilization of inpatient mental health and substance use treatment", Peterson-KFF Health System Tracker, June 29, 2026. Merative MarketScan, adults 18–64 with large employer coverage, 2023. <https://www.healthsystemtracker.org/brief/cost-and-utilization-of-inpatient-mental-health-and-substance-use-treatment/>
- **KFF 2025:** "Health Costs Associated with Pregnancy, Childbirth, and Postpartum Care", KFF, September 2025. Merative MarketScan, employer plans, 2021–2023. <https://www.kff.org/health-costs/health-costs-associated-with-pregnancy-childbirth-and-postpartum-care/>
- **HCCI 2026a:** "Urgent care spending increased by 50% over 5 years, driven by higher use", Health Care Cost Institute, January 28, 2026. Employer-sponsored insurance, 2022. <https://healthcostinstitute.org/all-hcci-reports/urgent-care-spending-increased-by-50-over-5-years-driven-by-higher-use/>
- **HCCI 2024:** Chang, Martin, Pathak and Myers, "Price Markups for Clinical Labs: Employer-based Insurance Pays Hospital Outpatient Departments 3X Than Physician Offices and Independent Labs for Identical Tests", Health Care Cost Institute and West Health, October 2024. Employer-sponsored insurance, 2022, page 2. <https://healthcostinstitute.org/images/pdfs/HCCI%20Lab%20Brief_103124.pdf>
- **HCCI 2026b:** "Most spending on imaging services went to CT scans, x-rays and ultrasounds", Health Care Cost Institute, June 9, 2026. Employer-sponsored insurance, 2022. <https://healthcostinstitute.org/all-hcci-reports/most-spending-on-imaging-services-went-to-ct-scans-x-rays-and-ultrasounds/>
- **HealthPrices.org:** "Physical Therapy, Exercises", national average for employer-sponsored insurance (range $120–$186). Health Care Cost Institute, site launched October 29, 2024. <https://www.healthprices.org/physical-therapy-exercises/national>
- **Maine BOI 2025:** "Report on Data Call Related to Prescription Drug Coverage of Generics and Biosimilars", Maine Bureau of Insurance, May 2025. Section III, All Carriers, plan year 2023. <https://lldc.mainelegislature.org/Open/Rpts/hg9397_5_m2m345_2025.pdf>
- **Price indexes:** U.S. Bureau of Labor Statistics, CPI-U annual averages, via FRED: Medical care services, series CUUR0000SAM2 <https://fred.stlouisfed.org/series/CUUR0000SAM2>; Medical care commodities, series CUUR0000SAM1 <https://fred.stlouisfed.org/series/CUUR0000SAM1>

All figures were checked against the source pages in December 2026. When a default changes, update `src/assumptions.js`, this section, and `ASSUMPTIONS_VERSION`.

## 9. Rounding

Each line is rounded to cents; totals are rounded to cents; the results table displays whole dollars and the detail view displays cents.

## 10. Known simplifications

Without the per-person split, deductibles, out-of-pocket maximums, visit limits and thresholds assume use is spread evenly across the household (§3.1, §3.2); with it, "everyone else" counts as one person; a separate hospital deductible is one household pool; limits per condition or time period are not enforced; facility deductibles other than an annual hospital deductible (for example "after $250/$500 facility deductible") are not modeled; claim order fixed; ER visits assumed not to lead to admission.

Where the source gives a different cost share for part of a service, or for some people or places, the estimate uses the workbook's main value and the term carries a note saying so. These terms are not counted as low confidence:

- children (for example "$0 copay under age 18");
- primary care vs specialist providers;
- group vs individual therapy visits;
- virtual vs in-person urgent care;
- out-of-area emergency and urgent care;
- the plan's own facilities or named labs (for example "$0 copay for services rendered in SALUS facility");
- accidental injury care within 72 hours, which some plans cover in full;
- maternity stays named in the general hospital admission field (the childbirth estimate uses the maternity fields);
- specific items such as breast pumps or breast MRIs.

When the source gives only a range ("Copays range from $30-$50 depending on the service"), the column mixes services priced differently. Until a brochure correction settles it, a copay range uses its high end and a mixed range ("$0 to 20%") keeps the main value; either way the term is low confidence. All 2027 ranges have brochure corrections.

Wording with no effect on cost, such as prior-authorization reminders or "based on semiprivate room rate", is recognized and ignored. A few workbook typos (for example "deductilble") are corrected before parsing.
