// Engine unit tests (fixture plan, hand-computed) and golden tests against generated data.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const E = require("../src/engine.js");
const A = require("../src/assumptions.js");
const DATA = require("../generated/fehb-2027.json");
const GOLD = require("./test-scenarios.json");
const CATALOG = { services: A.SERVICES, rx: A.RX };

// ---------------------------------------------------------------- fixture
const amt = (v) => ({ value: v, status: "amount", raw: "$" + v });
const NA = { value: null, status: "na", raw: "Not applicable" };
function fixture({ optionType = "Traditional", ded = 500, oop = 5000, acct = null, acctType = "", rxOop = null, services = {}, rx = {} } = {}) {
  const fin = { deductible: ded === null ? NA : amt(ded), oopMax: oop === null ? NA : amt(oop), rxOopMax: rxOop ? amt(rxOop) : { value: null, status: "missing", raw: "" },
    rxOopMode: rxOop ? "separate" : "combined", rxOopConfidence: "high", rxOopDetails: "", accountAmount: acct ? amt(acct) : NA, netDeductible: NA };
  return {
    data: { terms: [], periodsPerYear: { Biweekly: 26, Monthly: 12 } },
    plan: {
      id: "TT::test", optionType, serviceArea: { nationwide: true },
      enrollments: { Self: { code: "TT1", rates: { "NP Active": { Biweekly: 100 } } } },
      benefits: { in: { accountType: acctType, financial: { Self: fin }, services, rx }, out: { services: {}, rx: {} } },
    },
  };
}
const inputs = (use, rxFills = {}, extra = {}) => Object.assign({
  enrollmentType: "Self", rateCategory: "NP Active", frequency: "Biweekly",
  use, rx: rxFills, allowed: { primaryCare: 200, specialist: 300, imaging: 1000, preventive: 300 }, days: {}, rxCost: { generic: 20, specialty: 5000 },
}, extra);
const copay = (amount, extra = {}) => ({ raw: "$" + amount + " Copayment", type: "copay", amount, ...extra });
const coins = (rate, extra = {}) => ({ raw: rate * 100 + "% Coinsurance", type: "coinsurance", rate, ...extra });

test("premium annualization uses periods per year", () => {
  const { data, plan } = fixture();
  assert.deepEqual(E.premium(data, plan, "Self", "NP Active", "Biweekly"), { enrollmentCode: "TT1", perPeriod: 100, periods: 26, annual: 2600 });
  assert.equal(E.premium(data, plan, "Self", "NP Active", "Monthly"), null);
});

test("fixed copay multiplies by visits and skips the deductible by default", () => {
  const { data, plan } = fixture({ services: { primaryCare: { visit: copay(25) } } });
  const r = E.estimate(data, plan, inputs({ primaryCare: 4 }), CATALOG);
  assert.equal(r.medical, 100);
  assert.equal(r.total, 2700);
  assert.equal(r.lines[0].towardDeductible, 0);
});

test("coinsurance applies the deductible first (traditional default)", () => {
  // 3 scans x $1000, 20% after $500 deductible: 500 + 0.2*500 + 0.2*1000*2 = 1000
  const { data, plan } = fixture({ services: { imaging: { scan: coins(0.2) } } });
  const r = E.estimate(data, plan, inputs({ imaging: 3 }), CATALOG);
  assert.equal(r.medical, 1000);
  assert.ok(r.assumptions.some((a) => /before coinsurance/.test(a)));
});

test("explicit deductible waiver is honored", () => {
  const { data, plan } = fixture({ services: { imaging: { scan: coins(0.2, { deductible: "waived" }) } } });
  assert.equal(E.estimate(data, plan, inputs({ imaging: 3 }), CATALOG).medical, 600);
});

test("HDHP: copay applies only after the deductible is met", () => {
  // $2000 deductible; 12 PCP visits at $200 with $20 copay: 10 visits fill the deductible, then 2 x $20
  const { data, plan } = fixture({ optionType: "HDHP", ded: 2000, services: { primaryCare: { visit: copay(20) } } });
  const r = E.estimate(data, plan, inputs({ primaryCare: 12 }), CATALOG);
  assert.equal(r.medical, 2040);
  assert.equal(r.lines[0].towardDeductible, 2000);
});

test("preventive care is not subject to the deductible even in an HDHP", () => {
  const { data, plan } = fixture({ optionType: "HDHP", ded: 2000, services: { preventive: { visit: { raw: "Member Pays Nothing", type: "nothing" } } } });
  assert.equal(E.estimate(data, plan, inputs({ preventive: 2 }), CATALOG).medical, 0);
});

test("member pays all charges is outside the OOP maximum", () => {
  const { data, plan } = fixture({ oop: 100, services: { primaryCare: { visit: { raw: "Member Pays All Charges", type: "all" } } } });
  const r = E.estimate(data, plan, inputs({ primaryCare: 2 }), CATALOG);
  assert.equal(r.medical, 400);
  assert.deepEqual(r.flags.notCovered, ["Primary care visit"]);
});

test("out-of-pocket maximum caps covered spending", () => {
  const { data, plan } = fixture({ oop: 1500, services: { imaging: { scan: coins(0.5) } } });
  const r = E.estimate(data, plan, inputs({ imaging: 10 }), CATALOG);
  assert.equal(r.medical, 1500);
  assert.equal(r.worstCase, 2600 + 1500);
});

test("separate Rx OOP maximum is tracked separately", () => {
  const { data, plan } = fixture({ oop: 1000, rxOop: 600, services: { imaging: { scan: coins(0.5) } }, rx: { specialty: { tier: 5, label: "Specialty Tier", term: coins(0.5) } } });
  const r = E.estimate(data, plan, inputs({ imaging: 10 }, { specialty: 1 }), CATALOG);
  assert.equal(r.medical, 1000);
  assert.equal(r.rx, 600);
  assert.equal(r.worstCase, 2600 + 1600);
});

test("a drug category supplied by a correction has no tier number and a shared Rx deductible", () => {
  const sd = { amount: 1000, key: "rx" };
  const { data, plan } = fixture({ rx: {
    generic: { tier: 1, label: "Preferred Generic", term: copay(10, { deductible: "waived", sepDeductible: sd }) },
    specialty: { tier: null, label: "Not listed in workbook", term: coins(0.45, { raw: "", deductible: "waived", sepDeductible: sd }) },
  } });
  const r = E.estimate(data, plan, inputs({}, { generic: 10, specialty: 1 }), CATALOG);
  const spec = r.lines.find((l) => l.service === "specialty");
  assert.equal(spec.component, "Not listed in workbook");
  // Generic fills (10 x $20) go toward the $1,000 Rx deductible first; specialty pays the other $800, then 45%.
  assert.equal(r.rx, 200 + 800 + 0.45 * 4200);
});

test("no OOP maximum means worst case is not bounded", () => {
  const { data, plan } = fixture({ oop: null });
  assert.equal(E.estimate(data, plan, inputs({}), CATALOG).worstCase, null);
});

test("HSA is credited in full; HRA is capped at modeled spending", () => {
  let f = fixture({ acct: 1000, acctType: "Health Savings Account", services: { primaryCare: { visit: copay(25) } } });
  let r = E.estimate(f.data, f.plan, inputs({ primaryCare: 2 }), CATALOG);
  assert.equal(r.hsaCredit, 1000);
  assert.equal(r.total, 2600 + 50 - 1000);
  f = fixture({ acct: 1000, acctType: "Health Reimbursement Arrangement", services: { primaryCare: { visit: copay(25) } } });
  r = E.estimate(f.data, f.plan, inputs({ primaryCare: 2 }), CATALOG);
  assert.equal(r.hraCredit, 50);
  assert.equal(r.total, 2600);
});

test("unresolved terms are excluded and mark the plan insufficient", () => {
  const { data, plan } = fixture({ services: { primaryCare: { visit: { raw: "", type: "unresolved", confidence: "unresolved", notes: ["No benefit value in source"] } } } });
  const r = E.estimate(data, plan, inputs({ primaryCare: 3 }), CATALOG);
  assert.equal(r.medical, 0);
  assert.equal(r.group, "insufficient");
  assert.equal(r.unresolved.length, 1);
});

test("per-day copay with an admission cap", () => {
  const { data, plan } = fixture({ ded: 0, services: { inpatientAdmission: { facility: copay(500, { perDay: true, capPerAdmission: 1500 }), surgeon: { raw: "Member Pays Nothing", type: "nothing" } } } });
  const r = E.estimate(data, plan, inputs({ inpatientAdmission: 1 }, {}, { allowed: { inpatientAdmission: 25000 }, days: { inpatientAdmission: 5 } }), CATALOG);
  assert.equal(r.medical, 1500);
});

test("rounding to cents", () => {
  assert.equal(E.round2(0.1 + 0.2), 0.3);
  assert.equal(E.round2(1.005), 1.01);
});

test("presets scale by household except big events", () => {
  const p = A.presetFor("heavy", "Self & Family");
  assert.equal(p.use.primaryCare, 18);
  assert.equal(p.use.inpatientAdmission, 1);
});

test("presets split diagnostic tests into labs and X-rays (light 1+0, typical 3+1, heavy 10+2)", () => {
  const n = (name) => { const u = A.presetFor(name, "Self").use; return [u.labs, u.xray || 0]; };
  assert.deepEqual([n("light"), n("typical"), n("heavy")], [[1, 0], [3, 1], [10, 2]]);
});

test("lab and X-ray terms are priced separately (FEP Blue Focus: first 10 labs $0)", () => {
  const plan = findPlan("13", "FEP Blue Focus");
  const r = E.estimate(DATA, plan, Object.assign({ enrollmentType: "Self", rateCategory: "NP Active", frequency: "Biweekly",
    use: { labs: 10, xray: 2 }, rx: {}, allowed: { labs: 33, xray: 318 }, days: {}, rxCost: {} }), CATALOG);
  const line = (k) => r.lines.find((l) => l.service === k);
  assert.equal(line("labs").memberCost, 0);
  // 2 X-rays at $318 go toward the $1,000 deductible.
  assert.equal(line("xray").memberCost, 636);
});

// ---------------------------------------------------------------- golden tests on real data
const findPlan = (code, option) => DATA.plans.find((p) => p.planCode === code && p.optionName === option);

test("golden: data counts", () => {
  assert.equal(DATA.plans.length, GOLD.counts.planOptions);
  assert.equal(DATA.plans.filter((p) => p.serviceArea.nationwide).length, GOLD.counts.nationwidePlans);
  for (const p of DATA.plans) {
    assert.deepEqual(Object.keys(p.enrollments).sort(), ["Self", "Self & Family", "Self Plus One"]);
    assert.ok(p.benefits.in && p.benefits.out);
  }
});

test("golden: premiums match the source workbook", () => {
  for (const g of GOLD.premiums) {
    const p = findPlan(g.planCode, g.option);
    assert.ok(p, g.planCode + " " + g.option);
    const pr = E.premium(DATA, p, g.enrollmentType, g.rateCategory, g.frequency);
    assert.equal(pr.enrollmentCode, g.enrollmentCode);
    assert.equal(pr.perPeriod, g.perPeriod);
    assert.equal(pr.annual, g.annual);
  }
});

test("golden: availability rules", () => {
  for (const g of GOLD.availability) {
    const p = findPlan(g.planCode, g.option);
    assert.equal(E.availability(p, g.location).status, g.status, g.why);
  }
  const loc = { state: "VA", county: "51059", zip: "" };
  const st = DATA.plans.map((p) => E.availability(p, loc).status);
  assert.equal(st.filter((s) => s === "yes").length, GOLD.counts.fairfaxAvailableNoZip);
  assert.equal(st.filter((s) => s === "maybe").length, GOLD.counts.fairfaxMaybeNoZip);
});

test("golden: every in-network drug tier label maps to a category", () => {
  for (const p of DATA.plans) for (const cat of Object.keys(p.benefits.in.rx)) assert.ok(A.RX.some((r) => r.key === cat), cat);
});

test("golden: breakdown reproduces the displayed total for every plan", () => {
  const inp = Object.assign({ enrollmentType: "Self & Family", rateCategory: "NP Active", frequency: "Biweekly", location: { state: "VA", county: "51059", zip: "22030" } },
    A.defaultAssumptions(), A.presetFor("heavy", "Self & Family"));
  const rows = E.compare(DATA, inp, CATALOG, null);
  assert.ok(rows.length > 10);
  for (const { result: r } of rows) {
    const lines = r.lines.filter((l) => l.status !== "unresolved").reduce((s, l) => s + l.memberCost, 0);
    assert.equal(E.round2(r.premium.annual + lines - r.hsaCredit - r.hraCredit), r.total, r.planId);
    if (r.oopMax !== null && r.rxOopMode === "combined") {
      const covered = r.lines.filter((l) => l.status !== "unresolved" && !l.notes.some((n) => /not covered/.test(n))).reduce((s, l) => s + l.memberCost, 0);
      assert.ok(covered <= r.oopMax + 0.01, r.planId + " exceeds OOP max");
    }
  }
});

// ---------------------------------------------------------------- default-assumption citations
test("assumptions: every default has a basis, and cited values reproduce from the source", () => {
  const KINDS = new Set(["cited", "derived", "author"]);
  const check = (key, value, b, money) => {
    assert.ok(b && KINDS.has(b.kind), key + ": missing or unknown basis");
    assert.ok(typeof b.note === "string" && b.note.length > 0, key + ": basis needs a note");
    if (b.kind === "author") return;
    assert.ok(A.SOURCES[b.source], key + ": unknown source " + b.source);
    if (b.kind === "cited" && money) {
      const expected = b.adjusted === false ? b.original : b.original * A.adjustmentFactor(b.dataYear, b.index);
      assert.ok(Number.isFinite(expected), key + ": cannot reproduce (missing index year?)");
      assert.equal(value, Math.round(expected), key + ": default does not match source x adjustment");
    }
  };
  for (const s of A.SERVICES) {
    check(s.key, s.allowed, s.basis, true);
    if (s.days) check(s.key + " days", s.days, s.daysBasis, false);
  }
  for (const r of A.RX) check("rx " + r.key, r.cost, r.basis, true);
  for (const [id, src] of Object.entries(A.SOURCES)) {
    for (const f of ["short", "title", "publisher", "published", "data", "url"]) assert.ok(src[f], id + ": source needs " + f);
    assert.match(src.url, /^https:\/\//, id + ": url must be https");
  }
  for (const [k, idx] of Object.entries(A.PRICE_INDEXES)) assert.ok(idx.values[idx.baseYear], k + " price index needs the base year");
  for (const r of A.RX) if (r.basis.kind === "cited") assert.equal(r.basis.index, "drugs", "rx " + r.key + ": drugs use the drug price index");
});

// ---------------------------------------------------------------- per-unit coinsurance floor and ceiling; overrides
test("coinsurance per-unit minimum and maximum", () => {
  const plan = DATA.plans.find((p) => p.id === "44::high");
  const rxOnly = (cat, fills, cost) => {
    const inp = Object.assign({ enrollmentType: "Self", rateCategory: "NP Active", frequency: "Biweekly" }, A.defaultAssumptions());
    inp.use = {}; inp.rx = { [cat]: fills }; inp.rxCost = Object.assign({}, inp.rxCost, { [cat]: cost });
    return inp;
  };
  // SAMBA High specialty (override): 30%, $160 maximum per fill, no deductible.
  let r = E.estimate(DATA, plan, rxOnly("specialty", 2, 6258), CATALOG);
  assert.equal(r.rx, 320);
  assert.equal(r.unresolved.length, 0);
  r = E.estimate(DATA, plan, rxOnly("specialty", 1, 400), CATALOG);
  assert.equal(r.rx, 120); // 30% of $400 is under the cap
  // Compass Rose High non-preferred (override): 40% or $75, whichever is greater, never above the charge.
  const cr = DATA.plans.find((p) => p.id === "42::highoption");
  assert.equal(E.estimate(DATA, cr, rxOnly("nonPreferred", 1, 100), CATALOG).rx, 75);
  assert.equal(E.estimate(DATA, cr, rxOnly("nonPreferred", 1, 50), CATALOG).rx, 50);
  assert.equal(E.estimate(DATA, cr, rxOnly("nonPreferred", 1, 1000), CATALOG).rx, 400);
});

test("overridden terms carry their citation", () => {
  const plan = DATA.plans.find((p) => p.id === "44::standard");
  const t = E.term(DATA, plan.benefits.in.rx.specialty.term);
  assert.equal(t.type, "coinsurance");
  assert.equal(t.maxPerUnit, 240);
  assert.match(t.override.citation, /RI 71-015.*page 82/);
  assert.match(t.notes[0], /^Corrected by manual review/);
});

// ---------------------------------------------------------------- visit limits, thresholds, copay plus coinsurance (#5)
const withAllowed = (use, allowed, extra = {}) => inputs(use, {}, Object.assign({ allowed }, extra));

test("visit limit: units beyond the limit are not covered and sit outside the OOP maximum", () => {
  const { data, plan } = fixture({ oop: 100, services: { chiropractic: { visit: copay(20, { limit: { units: 20, group: null } }) } } });
  const r = E.estimate(data, plan, withAllowed({ chiropractic: 24 }, { chiropractic: 75 }), CATALOG);
  // 20 visits x $20 = $400, capped at the $100 OOP maximum; 4 visits x $75 = $300 not covered.
  assert.equal(r.medical, 400);
  assert.match(r.lines[0].notes.join(" "), /4 of 24 units are over the plan's limit of 20/);
  assert.ok(r.flags.notCovered.some((n) => /visit limit/.test(n)));
});

test("visit limit shared across therapies, scaled per person", () => {
  const lim = { units: 10, group: "occupationalTherapy+physicalTherapy" };
  const { data, plan } = fixture({ services: {
    physicalTherapy: { visit: copay(30, { limit: lim }) }, occupationalTherapy: { visit: copay(30, { limit: lim }) } } });
  const allowed = { physicalTherapy: 100, occupationalTherapy: 100 };
  // Self: 8 PT + 6 OT = 14 visits; 10 covered at $30, 4 not covered at $100.
  let r = E.estimate(data, plan, withAllowed({ physicalTherapy: 8, occupationalTherapy: 6 }, allowed), CATALOG);
  assert.equal(r.medical, 8 * 30 + 2 * 30 + 4 * 100);
  // Two people: limit 20 for the household, all 14 covered.
  r = E.estimate(data, plan, withAllowed({ physicalTherapy: 8, occupationalTherapy: 6 }, allowed, { people: 2 }), CATALOG);
  assert.equal(r.medical, 14 * 30);
});

test("threshold: copay for the first N visits, then coinsurance after the deductible, shared across office visits", () => {
  const after = { units: 3, group: "office1", term: { type: "coinsurance", rate: 0.3, deductible: "applies" } };
  const { data, plan } = fixture({ ded: 100, services: {
    primaryCare: { visit: copay(10, { after }) }, specialist: { visit: copay(10, { after }) } } });
  // 2 PCP ($200) + 3 specialist ($300): visits 1-3 at $10; visits 4-5 (specialist) pay $100 deductible + 30% of $200 + 30% of $300.
  const r = E.estimate(data, plan, withAllowed({ primaryCare: 2, specialist: 3 }, { primaryCare: 200, specialist: 300 }), CATALOG);
  assert.equal(r.medical, 30 + 100 + 0.3 * 200 + 0.3 * 300);
  assert.match(r.lines[1].notes.join(" "), /2 of 3 after the first 3 per person \(count shared/);
});

test("threshold: N free visits, then coinsurance", () => {
  const after = { units: 5, term: { type: "coinsurance", rate: 0.25, deductible: "waived" } };
  const { data, plan } = fixture({ services: { primaryCare: { visit: { raw: "Member Pays Nothing", type: "nothing", after } } } });
  assert.equal(E.estimate(data, plan, withAllowed({ primaryCare: 7 }, { primaryCare: 200 }), CATALOG).medical, 100);
});

test("per-day copay plus coinsurance (GEHA High style)", () => {
  // $10,000 stay, 3 days: $200 x 3 = $600 copay, then 20% of $9,400 = $1,880. Deductible waived for clarity.
  const t = coins(0.2, { deductible: "waived", plusCopay: { amount: 200, perDay: true, capPerAdmission: 1000 } });
  const { data, plan } = fixture({ services: { mentalHealthInpatient: { facility: t } } });
  const r = E.estimate(data, plan, withAllowed({ mentalHealthInpatient: 1 }, { mentalHealthInpatient: 10000 }, { days: { mentalHealthInpatient: 3 } }), CATALOG);
  assert.equal(r.medical, 2480);
});

test("separate hospital deductible is paid once across services, then coinsurance", () => {
  const t = coins(0.2, { sepDeductible: { amount: 500, key: "hospital" } });
  const { data, plan } = fixture({ ded: null, services: { imaging: { scan: t }, outpatientSurgery: { facility: t } } });
  // Imaging $1,000: $500 hospital deductible + 20% of $500 = $600. Surgery facility 70% of $5,000 = $3,500: 20% = $700.
  const r = E.estimate(data, plan, withAllowed({ imaging: 1, outpatientSurgery: 1 }, { imaging: 1000, outpatientSurgery: 5000 }), CATALOG);
  assert.equal(r.medical, 1300);
});

test("0% coinsurance with a separate hospital deductible costs only the deductible (HealthPartners High maternity)", () => {
  const stay = coins(0, { deductible: "waived", sepDeductible: { amount: 500, key: "hospital" } });
  const { data, plan } = fixture({ services: { maternity: { facility: stay, professional: { raw: "Nothing", type: "nothing" } } } });
  const r = E.estimate(data, plan, withAllowed({ maternity: 1 }, { maternity: 20000 }), CATALOG);
  assert.equal(r.medical, 500);
});

test("plans with unresolved terms are not ranked and do not displace ranked plans", () => {
  const mk = (id, premium, specialty) => {
    const { plan } = fixture({ rx: specialty ? { specialty: { tier: 4, label: "Specialty", term: specialty } } : {} });
    plan.id = id;
    plan.enrollments.Self.rates["NP Active"].Biweekly = premium;
    return plan;
  };
  const na = { raw: "Not applicable", type: "not_applicable" };
  const data = { terms: [], periodsPerYear: { Biweekly: 26 }, plans: [mk("A", 100, coins(0.3)), mk("B", 50, na), mk("C", 120, coins(0.3))] };
  const rows = E.compare(data, inputs({}, { specialty: 1 }), CATALOG);
  const byId = Object.fromEntries(rows.map((r) => [r.plan.id, r]));
  assert.equal(byId.B.result.group, "insufficient");
  assert.deepEqual([byId.A.rank, byId.B.rank, byId.C.rank], [1, null, 2]);
  assert.equal(byId.B.rankMin, null);
});

test("household size used for limits matches the preset household factor", () => {
  assert.deepEqual(E.PEOPLE_FOR_LIMITS, A.HOUSEHOLD_FACTOR);
});

// ---------------------------------------------------------------- per-person (embedded) limits (#4)
// Self Plus One fixture: Self deductible $500 / OOP $1,000, family $1,000 / $2,000. Imaging is 20% after the deductible.
function familyFixture({ rules = null, ded = [500, 1000], oop = [1000, 2000], services } = {}) {
  const f = fixture({ ded: ded[0], oop: oop[0], services: services || { imaging: { scan: coins(0.2, { deductible: "applies" }) } } });
  const b = f.plan.benefits.in;
  b.financial["Self Plus One"] = Object.assign({}, b.financial.Self, { deductible: amt(ded[1]), oopMax: amt(oop[1]) });
  f.plan.enrollments["Self Plus One"] = { code: "TT2", rates: { "NP Active": { Biweekly: 200 } } };
  if (rules) b.familyLimits = rules;
  return f;
}
const famInputs = (use, persons, extra = {}) => withAllowed(use, { imaging: 1000, physicalTherapy: 100 },
  Object.assign({ enrollmentType: "Self Plus One" }, persons ? { persons } : {}, extra));
const onePerson = (use) => [{ use, rx: {} }, { use: {}, rx: {} }];

test("household counts assume an even spread: family deductible applies, results unchanged", () => {
  const { data, plan } = familyFixture();
  // 3 x $1,000: $1,000 family deductible, then 20% of $2,000.
  const r = E.estimate(data, plan, famInputs({ imaging: 3 }), CATALOG);
  assert.equal(r.medical, 1400);
  assert.equal(r.limits.deductible.perPerson, 500);
  assert.ok(r.assumptions.some((a) => /spread evenly over 2 people/.test(a) && /Split by person/.test(a)));
});

test("split by person: one person's deductible stops at the Self amount (embedded)", () => {
  const { data, plan } = familyFixture();
  // Person 1 has all 3 scans: $500 deductible, then 20% of $2,500 = $500.
  const r = E.estimate(data, plan, famInputs({}, onePerson({ imaging: 3 })), CATALOG);
  assert.equal(r.medical, 1000);
  assert.deepEqual(r.byPerson.map((p) => p.cost), [1000, 0]);
  assert.equal(r.byPerson[0].towardDeductible, 500);
  assert.equal(r.lines[0].units, 3);
});

test("split by person: two people each meet their own deductible, then the family amount stops both", () => {
  const { data, plan } = familyFixture({ ded: [700, 1000] });
  // Person 1: $700 then 20% of $300 = $60. Person 2: family room $300 then 20% of $700 = $140.
  const r = E.estimate(data, plan, famInputs({}, [{ use: { imaging: 1 }, rx: {} }, { use: { imaging: 1 }, rx: {} }]), CATALOG);
  assert.deepEqual(r.byPerson.map((p) => p.towardDeductible), [700, 300]);
  assert.equal(r.medical, 760 + 440);
});

test("aggregate deductible from a brochure rule: one person pays the whole family deductible", () => {
  const { data, plan } = familyFixture({ oop: [5000, 10000], rules: { deductible: { mode: "aggregate", note: "n", citation: "c", url: "", reviewed: "2026-12-03" } } });
  const r = E.estimate(data, plan, famInputs({}, onePerson({ imaging: 3 })), CATALOG);
  assert.equal(r.medical, 1400);
  assert.equal(r.limits.deductible.perPerson, null);
  assert.equal(r.limits.deductible.mode, "aggregate");
});

test("embedded out-of-pocket maximum caps one person at the Self amount", () => {
  const { data, plan } = familyFixture({ services: { imaging: { scan: coins(0.5, { deductible: "waived" }) } } });
  // 5 x $1,000 at 50% = $2,500. One person: capped at $1,000. Household (even spread): capped at $2,000.
  assert.equal(E.estimate(data, plan, famInputs({}, onePerson({ imaging: 5 })), CATALOG).medical, 1000);
  assert.equal(E.estimate(data, plan, famInputs({ imaging: 5 }), CATALOG).medical, 2000);
  // Two people: $1,000 each reaches the $2,000 family maximum.
  const both = [{ use: { imaging: 3 }, rx: {} }, { use: { imaging: 3 }, rx: {} }];
  assert.equal(E.estimate(data, plan, famInputs({}, both), CATALOG).medical, 2000);
});

test("a brochure per-person amount replaces the Self amount", () => {
  const rule = { mode: "embedded", perPerson: 1500, note: "n", citation: "c", url: "", reviewed: "2026-12-03" };
  const { data, plan } = familyFixture({ rules: { oopMax: rule }, services: { imaging: { scan: coins(0.5, { deductible: "waived" }) } } });
  assert.equal(E.estimate(data, plan, famInputs({}, onePerson({ imaging: 5 })), CATALOG).medical, 1500);
});

test("visit limits count per person when split", () => {
  const lim = { units: 20, group: null };
  const { data, plan } = familyFixture({ services: { physicalTherapy: { visit: copay(30, { limit: lim }) } } });
  // Household mode: limit 40 for two people, all 30 covered. One person with all 30: 10 over the limit.
  assert.equal(E.estimate(data, plan, famInputs({ physicalTherapy: 30 }), CATALOG).medical, 900);
  assert.equal(E.estimate(data, plan, famInputs({}, onePerson({ physicalTherapy: 30 })), CATALOG).medical, 20 * 30 + 10 * 100);
});

test("Self enrollment ignores per-person counts; presets in compare use household counts", () => {
  const { data, plan } = familyFixture();
  const r = E.estimate(data, plan, famInputs({ imaging: 1 }, onePerson({ imaging: 3 }), { enrollmentType: "Self" }), CATALOG);
  assert.equal(r.medical, 500 + 0.2 * 500);
  assert.equal(r.byPerson, undefined);
  data.plans = [plan];
  const rows = E.compare(data, Object.assign(famInputs({}, onePerson({ imaging: 3 })), { location: { state: "VA" } }), CATALOG,
    { heavy: { use: { imaging: 3 }, rx: {} } });
  assert.equal(rows[0].result.medical, 1000);
  assert.equal(rows[0].presets.heavy, 5200 + 1400);
});

test("everyone else is treated as one person, with a note", () => {
  const { data, plan } = familyFixture();
  plan.benefits.in.financial["Self & Family"] = plan.benefits.in.financial["Self Plus One"];
  plan.enrollments["Self & Family"] = { code: "TT3", rates: { "NP Active": { Biweekly: 300 } } };
  const r = E.estimate(data, plan, famInputs({}, [{ use: {}, rx: {} }, { use: {}, rx: {} }, { use: { imaging: 3 }, rx: {} }], { enrollmentType: "Self & Family" }), CATALOG);
  assert.equal(r.medical, 1000);
  assert.ok(r.assumptions.some((a) => /Everyone else/.test(a)));
});

test("generated data: brochure family rules reach the engine", () => {
  const plan = DATA.plans.find((p) => p.id === "B6::hdhp");
  const lims = E.familyLimits(plan.benefits.in, "Self & Family");
  assert.equal(lims.deductible.mode, "aggregate");
  assert.equal(lims.deductible.perPerson, null);
  assert.equal(lims.oopMax.mode, "embedded");
  assert.equal(lims.oopMax.perPerson, plan.benefits.in.financial.Self.oopMax.value);
  // UX Basic: the Self Only maximum is corrected from the brochure, and the per-person limit follows it.
  const ux = DATA.plans.find((p) => p.id === "UX::basicoption");
  assert.equal(ux.benefits.in.financial.Self.oopMax.value, 6500);
  assert.match(ux.benefits.in.financial.Self.oopMax.override.citation, /RI 73-017\), page 23/);
  assert.equal(E.familyLimits(ux.benefits.in, "Self Plus One").oopMax.perPerson, 6500);
});
