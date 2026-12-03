/*
 * Default assumptions: service catalog, cited default allowed charges, drug costs and
 * utilization presets. Every value here is an editable ASSUMPTION, not an FEHB-provided
 * price. Each default carries a `basis` naming its source (or marking it as the author's estimate). See docs/calculation-methodology.md, section "Default assumptions".
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FEHBAssumptions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ASSUMPTIONS_VERSION = "2027.3";
  const ASSUMPTIONS_SOURCE =
    "Defaults are national averages for people with employer coverage, taken from published analyses " +
    "by KFF, the Health Care Cost Institute (HCCI) and the Maine Bureau of Insurance. Medical prices are " +
    "adjusted to 2025 dollars with BLS consumer price indexes for medical care. A few values have no " +
    "published source and are the tool author's estimates; they are marked. Real prices vary widely by " +
    "area, provider and plan.";

  // Price adjustment to 2025 dollars with BLS CPI-U indexes (U.S. city average, annual averages,
  // read from FRED). factor = index[baseYear] / index[source data year]. Medical services use
  // Medical care services; drugs use Medical care commodities (the Prescription drugs series is
  // no longer published on FRED).
  const PRICE_INDEXES = {
    medical: {
      series: "CUUR0000SAM2", name: "BLS CPI-U Medical care services (annual average)", baseYear: 2025,
      values: { 2018: 517.805, 2021: 573.096, 2022: 597.710, 2023: 595.636, 2025: 632.777 },
    },
    drugs: {
      series: "CUUR0000SAM1", name: "BLS CPI-U Medical care commodities (annual average)", baseYear: 2025,
      values: { 2023: 404.309, 2024: 412.836, 2025: 416.730 },
    },
  };

  function adjustmentFactor(dataYear, indexKey) {
    const idx = PRICE_INDEXES[indexKey || "medical"];
    const at = (y) => idx.values[y];
    const base = Array.isArray(dataYear) ? dataYear.reduce((a, y) => a + at(y), 0) / dataYear.length : at(dataYear);
    return at(idx.baseYear) / base;
  }

  // Citable sources. Every default with basis "cited" or "derived" refers to one of these.
  const SOURCES = {
    kffCommon: {
      short: "KFF 2020",
      title: "How costly are common health services in the United States?",
      publisher: "Peterson-KFF Health System Tracker", published: "2020-11-04",
      data: "IBM MarketScan, large employer plans, 2018 allowed amounts (plan plus enrollee payments)",
      url: "https://www.healthsystemtracker.org/chart-collection/how-costly-are-common-health-services-in-the-united-states/",
    },
    kffMentalInpatient: {
      short: "KFF 2026",
      title: "Cost and utilization of inpatient mental health and substance use treatment",
      publisher: "Peterson-KFF Health System Tracker", published: "2026-06-29",
      data: "Merative MarketScan, adults 18-64 with large employer coverage, 2023",
      url: "https://www.healthsystemtracker.org/brief/cost-and-utilization-of-inpatient-mental-health-and-substance-use-treatment/",
    },
    kffPregnancy: {
      short: "KFF 2025",
      title: "Health Costs Associated with Pregnancy, Childbirth, and Postpartum Care",
      publisher: "KFF", published: "2025-09",
      data: "Merative MarketScan, women in employer plans, 2021-2023",
      url: "https://www.kff.org/health-costs/health-costs-associated-with-pregnancy-childbirth-and-postpartum-care/",
    },
    hcciUrgentCare: {
      short: "HCCI 2026a",
      title: "Urgent care spending increased by 50% over 5 years, driven by higher use",
      publisher: "Health Care Cost Institute", published: "2026-01-28",
      data: "Employer-sponsored insurance claims, 2022 (evaluation and management visits)",
      url: "https://healthcostinstitute.org/all-hcci-reports/urgent-care-spending-increased-by-50-over-5-years-driven-by-higher-use/",
    },
    hcciImaging: {
      short: "HCCI 2026b",
      title: "Most spending on imaging services went to CT scans, x-rays and ultrasounds",
      publisher: "Health Care Cost Institute", published: "2026-06-09",
      data: "Employer-sponsored insurance claims, 2022",
      url: "https://healthcostinstitute.org/all-hcci-reports/most-spending-on-imaging-services-went-to-ct-scans-x-rays-and-ultrasounds/",
    },
    hcciLab: {
      short: "HCCI 2024",
      title: "Price Markups for Clinical Labs: Employer-based Insurance Pays Hospital Outpatient Departments 3X Than Physician Offices and Independent Labs for Identical Tests",
      publisher: "Health Care Cost Institute and West Health", published: "2024-10",
      data: "Employer-sponsored insurance claims, 2022 (198 million clinical lab tests, about a third of such claims)",
      url: "https://healthcostinstitute.org/images/pdfs/HCCI%20Lab%20Brief_103124.pdf",
    },
    healthPricesPT: {
      short: "HealthPrices.org",
      title: "Physical Therapy, Exercises: national average",
      publisher: "Health Care Cost Institute (HealthPrices.org)", published: "2024-10-29",
      data: "Employer-sponsored insurance; the data year is not stated on the page",
      url: "https://www.healthprices.org/physical-therapy-exercises/national",
    },
    maineRx: {
      short: "Maine BOI 2025",
      title: "Report on Data Call Related to Prescription Drug Coverage of Generics and Biosimilars",
      publisher: "Maine Bureau of Insurance", published: "2025-05",
      data: "Seven commercial carriers in Maine, plan year 2023, 30-day prescriptions (Section III, All Carriers table)",
      url: "https://lldc.mainelegislature.org/Open/Rpts/hg9397_5_m2m345_2025.pdf",
    },
  };

  // basis.kind: "cited"  - value = basis.original x adjustmentFactor(basis.dataYear, basis.index), rounded to dollars
  //                        (or basis.original itself when basis.adjusted is false);
  //             "derived" - computed from a cited value as explained in basis.note;
  //             "author"  - the tool author's estimate; no published source.
  // daysBasis has the same shape for the default days per stay.
  const SERVICES = [
    { key: "preventive", label: "Preventive care visit", unit: "visit", allowed: 300, days: null,
      help: "Annual physical, well-child visit or screening. Usually $0 in-network.",
      basis: { kind: "author", note: "No single published average covers the mix of preventive visits and screenings. Usually $0 in-network, so it rarely affects results." } },
    { key: "primaryCare", label: "Primary care visit", unit: "visit", allowed: 110, days: null,
      help: "Office visit with a primary care provider for an illness or follow-up.",
      basis: { kind: "cited", source: "kffCommon", original: 89.79, dataYear: 2018,
        note: "Established-patient office visit, level 3 (the most common level)." } },
    { key: "specialist", label: "Specialist visit", unit: "visit", allowed: 162, days: null,
      help: "Office visit with a specialist such as a dermatologist or cardiologist.",
      basis: { kind: "cited", source: "kffCommon", original: 132.81, dataYear: 2018,
        note: "Established-patient office visit, level 4. Using level 4 for specialists is the author's choice." } },
    { key: "urgentCare", label: "Urgent care visit", unit: "visit", allowed: 233, days: null, help: "",
      basis: { kind: "cited", source: "hcciUrgentCare", original: 220, dataYear: 2022, note: "Average price of an urgent care visit." } },
    { key: "emergency", label: "Emergency room visit", unit: "visit", allowed: 2388, days: null,
      help: "Assumes the visit does not result in a hospital admission.",
      basis: { kind: "cited", source: "hcciUrgentCare", original: 2256, dataYear: 2022, note: "Average price of an emergency room visit." } },
    { key: "labs", label: "Lab test", unit: "test", allowed: 33, days: null,
      help: "Blood tests and urinalysis.",
      basis: { kind: "cited", source: "hcciLab", original: 31.31, dataYear: 2022,
        note: "Average payment per test: close to $6.2 billion for 198 million lab tests (page 2). Hospital outpatient labs cost several times more than independent labs." } },
    { key: "xray", label: "X-ray or ultrasound", unit: "test", allowed: 318, days: null,
      help: "Plain X-rays and ultrasounds. CT, MRI and PET scans are separate.",
      basis: { kind: "cited", source: "hcciImaging", original: 300, dataYear: 2022,
        note: "\"A standard x-ray cost just under $300 on average.\" The article gives no exact figure and no ultrasound price." } },
    { key: "imaging", label: "CT, MRI or PET scan", unit: "scan", allowed: 1522, days: null, help: "",
      basis: { kind: "cited", source: "hcciImaging", original: 1438, dataYear: 2022,
        note: "Average CT scan price, the most-used of the three. An MRI averaged $1,959." } },
    { key: "physicalTherapy", label: "Physical therapy visit", unit: "visit", allowed: 156, days: null, help: "",
      basis: { kind: "cited", source: "healthPricesPT", original: 156, dataYear: null, adjusted: false,
        note: "Not adjusted for inflation because the data year is not stated." } },
    { key: "occupationalTherapy", label: "Occupational therapy visit", unit: "visit", allowed: 156, days: null, help: "",
      basis: { kind: "derived", source: "healthPricesPT", note: "Assumed equal to a physical therapy visit; no separate published average was found." } },
    { key: "speechTherapy", label: "Speech therapy visit", unit: "visit", allowed: 156, days: null, help: "",
      basis: { kind: "derived", source: "healthPricesPT", note: "Assumed equal to a physical therapy visit; no separate published average was found." } },
    { key: "chiropractic", label: "Chiropractic visit", unit: "visit", allowed: 75, days: null, help: "",
      basis: { kind: "author", note: "No published national average for employer plans was found." } },
    { key: "mentalHealthVisit", label: "Mental health or substance use visit", unit: "visit", allowed: 150, days: null,
      help: "Therapy or psychiatry office visit.",
      basis: { kind: "author", note: "No published national average for employer plans was found." } },
    { key: "mentalHealthInpatient", label: "Mental health or substance use inpatient stay", unit: "stay", allowed: 16891, days: 6,
      help: "",
      basis: { kind: "cited", source: "kffMentalInpatient", original: 15900, dataYear: 2023, note: "Mean cost of a mental health admission (substance use admissions averaged $15,500)." },
      daysBasis: { kind: "cited", source: "kffMentalInpatient", note: "Median length of stay." } },
    { key: "outpatientSurgery", label: "Outpatient surgery", unit: "surgery", allowed: 9281, days: null,
      help: "Facility and surgeon charges combined (70% facility, 30% surgeon).",
      basis: { kind: "cited", source: "kffCommon", original: 7595, dataYear: 2018,
        note: "Outpatient meniscus repair, used as a typical outpatient procedure. The facility/surgeon split is the author's estimate." } },
    { key: "inpatientAdmission", label: "Hospital admission with surgery", unit: "admission", allowed: 57857, days: 3,
      help: "Facility and surgeon charges combined (80% facility, 20% surgeon).",
      basis: { kind: "cited", source: "kffCommon", original: 47345, dataYear: 2018,
        note: "Average surgical admission, including professional services. The facility/surgeon split is the author's estimate." },
      daysBasis: { kind: "author", note: "No published length of stay for this mix of surgeries was found." } },
    { key: "maternity", label: "Childbirth (prenatal care through delivery)", unit: "birth", allowed: 21940, days: 2,
      help: "Hospital stay plus professional maternity care (60% facility, 40% professional).",
      basis: { kind: "cited", source: "kffPregnancy", original: 20416, dataYear: [2021, 2022, 2023],
        note: "Average total cost of pregnancy, childbirth and postpartum care, not counting the newborn. The facility/professional split is the author's estimate." },
      daysBasis: { kind: "author", note: "A typical stay for an uncomplicated vaginal delivery." } },
    { key: "dme", label: "Durable medical equipment item", unit: "item", allowed: 500, days: null,
      help: "For example a CPAP machine, crutches or a blood glucose monitor.",
      basis: { kind: "author", note: "Equipment prices range from tens to thousands of dollars; no useful single average was found." } },
  ];

  // Drug costs are the gross cost per 30-day prescription (before manufacturer rebates), because
  // pharmacy coinsurance is applied to the pre-rebate price. 2023 values, adjusted to 2025 dollars
  // with the Medical care commodities index.
  const RX = [
    { key: "preventive", label: "Preventive drugs and vaccines", cost: 29,
      help: "Drugs on the plan's $0 preventive list, such as some vaccines and contraceptives.",
      basis: { kind: "derived", source: "maineRx", note: "Assumed equal to a generic fill; most preventive-list drugs are generics. Usually $0, so it rarely affects results." } },
    { key: "generic", label: "Generic drugs", cost: 29, help: "Cost per 30-day fill.",
      basis: { kind: "cited", source: "maineRx", original: 27.92, dataYear: 2023, index: "drugs",
        note: "Gross cost per generic prescription ($64.5M / 2.31M fills)." } },
    { key: "preferredBrand", label: "Preferred brand-name drugs", cost: 513, help: "Cost per 30-day fill.",
      basis: { kind: "cited", source: "maineRx", original: 497.24, dataYear: 2023, index: "drugs",
        note: "Gross cost per brand-name prescription ($162.3M / 326,448 fills)." } },
    { key: "nonPreferred", label: "Non-preferred drugs", cost: 513, help: "Cost per 30-day fill.",
      basis: { kind: "derived", source: "maineRx", note: "Assumed equal to the brand-name average; the source does not separate preferred and non-preferred drugs." } },
    { key: "specialty", label: "Specialty drugs", cost: 6258,
      help: "Cost per 30-day fill. Specialty drugs often dominate total cost.",
      basis: { kind: "cited", source: "maineRx", original: 6071.26, dataYear: 2023, index: "drugs",
        note: "Gross cost per specialty prescription ($316.0M / 52,047 fills)." } },
  ];

  /** One-line, human-readable basis for a default value. */
  function describeBasis(b, money) {
    if (!b) return "";
    const fmt = (n) => "$" + Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (b.kind === "author") return "Author's estimate. " + b.note;
    const src = SOURCES[b.source] ? SOURCES[b.source].short : b.source;
    if (b.kind === "derived") return "Derived from " + src + ". " + b.note;
    let s = src + ": ";
    if (money && b.original != null) {
      s += fmt(b.original);
      const yr = Array.isArray(b.dataYear) ? b.dataYear[0] + "-" + b.dataYear[b.dataYear.length - 1] : b.dataYear;
      if (yr) s += " (" + yr + ")";
      if (b.adjusted !== false && b.dataYear) s += ", × " + adjustmentFactor(b.dataYear, b.index).toFixed(3) + " to " + PRICE_INDEXES[b.index || "medical"].baseYear + " dollars";
      s += ". ";
    }
    return s + b.note;
  }

  // Household totals for one person. Presets are scaled for larger enrollments (see presetFor).
  const PRESETS = {
    light: {
      label: "Light year",
      use: { preventive: 1, primaryCare: 1, labs: 1 },
      rx: { generic: 0 },
    },
    typical: {
      label: "Typical year",
      use: { preventive: 1, primaryCare: 3, specialist: 2, urgentCare: 1, labs: 3, xray: 1 },
      rx: { generic: 12 },
    },
    heavy: {
      label: "Heavy year",
      use: {
        preventive: 1, primaryCare: 6, specialist: 8, emergency: 1, labs: 10, xray: 2, imaging: 2,
        physicalTherapy: 12, outpatientSurgery: 1, inpatientAdmission: 1,
      },
      rx: { generic: 24, preferredBrand: 12 },
    },
  };

  // Events that do not scale with household size in the presets.
  const NON_SCALING = new Set(["emergency", "outpatientSurgery", "inpatientAdmission", "maternity", "mentalHealthInpatient"]);
  const HOUSEHOLD_FACTOR = { "Self": 1, "Self Plus One": 2, "Self & Family": 3 };

  function presetFor(name, enrollmentType) {
    const p = PRESETS[name];
    if (!p) throw new Error("Unknown preset " + name);
    const f = HOUSEHOLD_FACTOR[enrollmentType] || 1;
    const use = {};
    for (const s of SERVICES) {
      const n = p.use[s.key] || 0;
      use[s.key] = NON_SCALING.has(s.key) ? n : n * f;
    }
    const rx = {};
    for (const r of RX) rx[r.key] = (p.rx[r.key] || 0) * f;
    return { use, rx };
  }

  function defaultAssumptions() {
    const allowed = {}, days = {}, rxCost = {};
    for (const s of SERVICES) {
      allowed[s.key] = s.allowed;
      if (s.days) days[s.key] = s.days;
    }
    for (const r of RX) rxCost[r.key] = r.cost;
    return { allowed, days, rxCost };
  }

  return {
    ASSUMPTIONS_VERSION, ASSUMPTIONS_SOURCE, PRICE_INDEXES, SOURCES, SERVICES, RX, PRESETS, HOUSEHOLD_FACTOR,
    presetFor, defaultAssumptions, adjustmentFactor, describeBasis,
  };
});
