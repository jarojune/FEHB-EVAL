/*
 * Default assumptions: service catalog, illustrative allowed charges, drug costs and
 * utilization presets. Every value here is an editable ASSUMPTION, not an FEHB-provided
 * price. See docs/calculation-methodology.md, section "Default assumptions".
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FEHBAssumptions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ASSUMPTIONS_VERSION = "2027.1";
  const ASSUMPTIONS_SOURCE =
    "Illustrative allowed charges chosen by the tool author. They are rough " +
    "planning values, not prices from FEHB, OPM or any carrier. A cited third-party table is planned.";

  // Order matters: services are processed in this order when applying the deductible.
  const SERVICES = [
    { key: "preventive", label: "Preventive care visit", unit: "visit", allowed: 300, days: null,
      help: "Annual physical, well-child visit or screening. Usually $0 in-network." },
    { key: "primaryCare", label: "Primary care visit", unit: "visit", allowed: 150, days: null,
      help: "Office visit with a primary care provider for an illness or follow-up." },
    { key: "specialist", label: "Specialist visit", unit: "visit", allowed: 250, days: null,
      help: "Office visit with a specialist such as a dermatologist or cardiologist." },
    { key: "urgentCare", label: "Urgent care visit", unit: "visit", allowed: 200, days: null, help: "" },
    { key: "emergency", label: "Emergency room visit", unit: "visit", allowed: 2500, days: null,
      help: "Assumes the visit does not result in a hospital admission." },
    { key: "labs", label: "Lab test or X-ray", unit: "test", allowed: 100, days: null,
      help: "Blood tests, urinalysis, X-rays and ultrasounds." },
    { key: "imaging", label: "CT, MRI or PET scan", unit: "scan", allowed: 1200, days: null, help: "" },
    { key: "physicalTherapy", label: "Physical therapy visit", unit: "visit", allowed: 120, days: null, help: "" },
    { key: "occupationalTherapy", label: "Occupational therapy visit", unit: "visit", allowed: 120, days: null, help: "" },
    { key: "speechTherapy", label: "Speech therapy visit", unit: "visit", allowed: 120, days: null, help: "" },
    { key: "chiropractic", label: "Chiropractic visit", unit: "visit", allowed: 75, days: null, help: "" },
    { key: "mentalHealthVisit", label: "Mental health or substance use visit", unit: "visit", allowed: 150, days: null,
      help: "Therapy or psychiatry office visit." },
    { key: "mentalHealthInpatient", label: "Mental health or substance use inpatient stay", unit: "stay", allowed: 15000, days: 7,
      help: "" },
    { key: "outpatientSurgery", label: "Outpatient surgery", unit: "surgery", allowed: 6000, days: null,
      help: "Facility and surgeon charges combined (70% facility, 30% surgeon)." },
    { key: "inpatientAdmission", label: "Hospital admission with surgery", unit: "admission", allowed: 25000, days: 3,
      help: "Facility and surgeon charges combined (80% facility, 20% surgeon)." },
    { key: "maternity", label: "Childbirth (prenatal care through delivery)", unit: "birth", allowed: 15000, days: 2,
      help: "Hospital stay plus professional maternity care (60% facility, 40% professional)." },
    { key: "dme", label: "Durable medical equipment item", unit: "item", allowed: 500, days: null,
      help: "For example a CPAP machine, crutches or a blood glucose monitor." },
  ];

  const RX = [
    { key: "preventive", label: "Preventive drugs and vaccines", cost: 20,
      help: "Drugs on the plan's $0 preventive list, such as some vaccines and contraceptives." },
    { key: "generic", label: "Generic drugs", cost: 15, help: "Cost per 30-day fill." },
    { key: "preferredBrand", label: "Preferred brand-name drugs", cost: 400, help: "Cost per 30-day fill." },
    { key: "nonPreferred", label: "Non-preferred drugs", cost: 600, help: "Cost per 30-day fill." },
    { key: "specialty", label: "Specialty drugs", cost: 6000,
      help: "Cost per 30-day fill. Specialty drugs often dominate total cost." },
  ];

  // Household totals for one person. Presets are scaled for larger enrollments (see presetFor).
  const PRESETS = {
    light: {
      label: "Light year",
      use: { preventive: 1, primaryCare: 1, labs: 1 },
      rx: { generic: 0 },
    },
    typical: {
      label: "Typical year",
      use: { preventive: 1, primaryCare: 3, specialist: 2, urgentCare: 1, labs: 4 },
      rx: { generic: 12 },
    },
    heavy: {
      label: "Heavy year",
      use: {
        preventive: 1, primaryCare: 6, specialist: 8, emergency: 1, labs: 12, imaging: 2,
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
    ASSUMPTIONS_VERSION, ASSUMPTIONS_SOURCE, SERVICES, RX, PRESETS, HOUSEHOLD_FACTOR,
    presetFor, defaultAssumptions,
  };
});
