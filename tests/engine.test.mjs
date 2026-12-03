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
