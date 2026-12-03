# Calculation Methodology

**Methodology version:** 1.0.0 · **Engine:** `src/engine.js` 1.0.0 · **Assumptions:** `src/assumptions.js` 2027.1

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

Services are processed in a fixed order (preventive, primary care, specialist, urgent care, ER, labs, imaging, PT, OT, speech, chiropractic, mental-health visit, mental-health stay, outpatient surgery, hospital admission, childbirth, DME), then drug categories (preventive, generic, preferred brand, non-preferred, specialty). Each unit is calculated separately, so the deductible and out-of-pocket maximum fill in that order.

| Benefit type | Member cost per unit |
|---|---|
| Copay | deductible portion + min(copay, remaining charge). Per-day copays multiply by days per stay, capped at the stated per-admission maximum. |
| Coinsurance | deductible portion + rate × remaining charge |
| Member pays nothing | $0 |
| Member pays all charges | full allowed charge; treated as not covered and **not** counted toward the OOP maximum |
| Not applicable / unresolved | not calculated; listed as unresolved; plan grouped "Insufficient data" |

Composite services split the allowed charge: outpatient surgery 70 % facility / 30 % surgeon; hospital admission 80 % facility / 20 % surgeon; childbirth 60 % facility / 40 % professional.

### Deductible applicability (in priority order)

1. The source text says the deductible applies → applies.
2. The source text says no deductible / deductible waived → does not apply.
3. Preventive care or preventive drugs → does not apply.
4. HDHP or CDHP plan → applies.
5. Traditional plan, prescription → does not apply.
6. Traditional plan, coinsurance → applies.
7. Traditional plan, copay → does not apply.

Rules 3–7 are assumptions and are listed in each plan's breakdown. The enrollment-type deductible is one household accumulator.

### Out-of-pocket maximum

The enrollment-type in-network OOP maximum caps covered spending. The prescription maximum is treated as **combined** with the medical maximum when it is blank, equal to the medical maximum, or described as combined/included; otherwise as a **separate** accumulator (flagged low confidence). With no OOP maximum, spending is uncapped and the worst case is "Not bounded by available data".

## 4. Plan accounts [§12.7]

- **HSA:** the full annual plan contribution is subtracted. It is the member's money and carries over whether or not it is spent.
- **HRA:** subtracted up to the modeled medical + drug cost, because it can only reimburse covered costs.
- Net deductible values in the source are displayed but never subtracted.

## 5. Worst case [§12.10]

`premium + medical OOP max (+ separate Rx OOP max) − HSA − min(HRA, OOP total)`.

## 6. Sensitivity and presets [§13]

- **Range:** the net estimate recalculated with every allowed charge and drug cost multiplied by 0.5 and by 1.5. The plan's rank under each is shown ("Rank steady" or "Rank #a–#b").
- **Light / heavy year:** the presets in `src/assumptions.js`, defined per person and multiplied by 1, 2 or 3 for Self, Self Plus One and Self & Family, except ER visits, surgeries, admissions, births and inpatient mental-health stays.

## 7. Confidence groups

| Group | Rule |
|---|---|
| Higher confidence | no unresolved or low-confidence items |
| Relies on assumptions | any low-confidence benefit term, inferred Rx OOP relationship, or flagged account contribution |
| Insufficient data to rank | any unresolved item used by the scenario |

## 8. Default assumptions

| Service | Unit | Allowed charge | Days |
|---|---|---:|---:|
| Preventive care visit | visit | $300 | |
| Primary care visit | visit | $150 | |
| Specialist visit | visit | $250 | |
| Urgent care visit | visit | $200 | |
| Emergency room visit | visit | $2,500 | |
| Lab test or X-ray | test | $100 | |
| CT, MRI or PET scan | scan | $1,200 | |
| Physical / occupational / speech therapy | visit | $120 | |
| Chiropractic visit | visit | $75 | |
| Mental health or substance use visit | visit | $150 | |
| Mental health or substance use inpatient stay | stay | $15,000 | 7 |
| Outpatient surgery | surgery | $6,000 | |
| Hospital admission with surgery | admission | $25,000 | 3 |
| Childbirth | birth | $15,000 | 2 |
| Durable medical equipment | item | $500 | |

| Drug category | Cost per fill |
|---|---:|
| Preventive | $20 |
| Generic | $15 |
| Preferred brand | $400 |
| Non-preferred | $600 |
| Specialty | $6,000 |

**Source:** illustrative values chosen by the tool author. They are rough planning figures, not prices from FEHB, OPM or any carrier. Replacing them with a cited third-party table is tracked as a follow-up issue; when that happens, this section and `ASSUMPTIONS_SOURCE` in `src/assumptions.js` must name the source and its date.

## 9. Rounding

Each line is rounded to cents; totals are rounded to cents; the results table displays whole dollars and the detail view displays cents.

## 10. Known simplifications

Household (not per-person) deductible and OOP; visit and day limits not enforced; copay-then-coinsurance terms model only the copay; separate facility deductibles not modeled; "first N visits free" not modeled; claim order fixed; ER visits assumed not to lead to admission.
