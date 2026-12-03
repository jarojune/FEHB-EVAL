/*
 * FEHB cost engine. Pure functions only: no DOM, no network, no storage.
 * The same file runs in the browser bundle and under Node for tests.
 * Formulas are documented in docs/calculation-methodology.md.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FEHBEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ENGINE_VERSION = "1.4.1";

  // Must match TERM_DEFAULTS in pipeline/build_data.py.
  const TERM_DEFAULTS = {
    amount: null, rate: null, perDay: false, capPerAdmission: null, minPerUnit: null, maxPerUnit: null,
    deductible: "unspecified", balanceBilling: false, confidence: "high", notes: [], details: "", override: null,
    limit: null, after: null, plusCopay: null, sepDeductible: null,
  };

  // People assumed to share a household's use when applying per-person visit limits and thresholds.
  // Must match HOUSEHOLD_FACTOR in src/assumptions.js (the presets scale use by the same numbers).
  const PEOPLE_FOR_LIMITS = { "Self": 1, "Self Plus One": 2, "Self & Family": 3 };

  // Facility/professional split of a service's allowed charge. Must match SERVICE_COLUMNS in build_data.py.
  const COMPONENT_SHARES = {
    outpatientSurgery: { facility: 0.7, surgeon: 0.3 },
    inpatientAdmission: { facility: 0.8, surgeon: 0.2 },
    maternity: { facility: 0.6, professional: 0.4 },
  };

  const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

  function term(data, ref) {
    if (ref === undefined || ref === null) return null;
    const t = typeof ref === "number" ? data.terms[ref] : ref;
    if (!t) return null;
    return Object.assign({}, TERM_DEFAULTS, t);
  }

  // ---------------------------------------------------------------- availability
  /**
   * @returns {{status: "yes"|"maybe"|"no", reason: string}}
   * county: 5-digit FIPS, "" (not chosen) or "other" (county not listed for any plan).
   */
  function availability(plan, loc) {
    const sa = plan.serviceArea || {};
    if (sa.nationwide) return { status: "yes", reason: "Available nationwide" };
    if (!loc || !loc.state) return { status: "no", reason: "No state selected" };
    if ((sa.states || []).includes(loc.state)) return { status: "yes", reason: "Available statewide in " + loc.state };
    const county = loc.county;
    if (!county || county === "other") return { status: "no", reason: "Not offered in the selected area" };
    if ((sa.counties || []).includes(county)) return { status: "yes", reason: "Available in the selected county" };
    const zips = (sa.partial || {})[county];
    if (zips) {
      if (loc.zip && /^\d{5}$/.test(loc.zip)) {
        return zips.includes(loc.zip)
          ? { status: "yes", reason: "Available for ZIP code " + loc.zip }
          : { status: "no", reason: "Not offered in ZIP code " + loc.zip };
      }
      return { status: "maybe", reason: "Offered in part of this county. Enter a ZIP code to confirm." };
    }
    return { status: "no", reason: "Not offered in the selected county" };
  }

  /** True when any plan covers only part of the county, so a ZIP code is needed. */
  function countyNeedsZip(data, state, county) {
    if (!county || county === "other") return false;
    return data.plans.some((p) => {
      const sa = p.serviceArea || {};
      return !sa.nationwide && !(sa.states || []).includes(state) && sa.partial && sa.partial[county];
    });
  }

  // ---------------------------------------------------------------- premium
  function premium(data, plan, enrollmentType, rateCategory, frequency) {
    const enr = plan.enrollments[enrollmentType];
    if (!enr) return null;
    const cat = enr.rates[rateCategory];
    if (!cat || cat[frequency] === undefined) return null;
    const periods = data.periodsPerYear[frequency];
    const perPeriod = cat[frequency];
    return { enrollmentCode: enr.code, perPeriod, periods, annual: round2(perPeriod * periods) };
  }

  // ---------------------------------------------------------------- deductible rules
  function deductibleRule(t, optionType, serviceKey, isRx) {
    if (t.deductible === "applies") return { applies: true, basis: "source" };
    if (t.deductible === "waived") return { applies: false, basis: "source" };
    if (serviceKey === "preventive") return { applies: false, basis: "Assumed: preventive care is not subject to the deductible" };
    if (optionType === "HDHP" || optionType === "CDHP")
      return { applies: true, basis: "Assumed: " + optionType + " deductible applies to non-preventive care" };
    if (isRx) return { applies: false, basis: "Assumed: prescriptions are not subject to the medical deductible" };
    if (t.type === "coinsurance") return { applies: true, basis: "Assumed: deductible applies before coinsurance" };
    return { applies: false, basis: "Assumed: copay is not subject to the deductible" };
  }

  function moneyValue(f) {
    return f && f.status === "amount" ? f.value : null;
  }

  /**
   * How a plan's deductible and out-of-pocket maximums apply to each person (methodology §3.2).
   * For each of deductible, oopMax and rxOopMax returns { family, perPerson, mode, rule }:
   * family is the household limit; perPerson is the most one person pays toward it, or null when
   * there is no separate per-person limit. Unless the plan's data records a brochure rule
   * (b.familyLimits), limits are "embedded" at the Self Only amount.
   */
  function familyLimits(b, enrollmentType) {
    const fin = b.financial[enrollmentType];
    const self = b.financial["Self"];
    const rules = b.familyLimits || {};
    const one = (field, family, selfValue) => {
      const rule = rules[field] || null;
      if (enrollmentType === "Self") return { family, perPerson: null, mode: "self", rule: null };
      const mode = rule ? rule.mode : "embedded";
      let perPerson = null;
      if (mode === "embedded" && family !== null) {
        perPerson = rule && typeof rule.perPerson === "number" ? rule.perPerson : selfValue;
        if (perPerson !== null && perPerson >= family) perPerson = null; // a per-person limit at or above the family limit never binds
      }
      return { family, perPerson, mode, rule };
    };
    return {
      deductible: one("deductible", moneyValue(fin.deductible), self ? moneyValue(self.deductible) : null),
      oopMax: one("oopMax", moneyValue(fin.oopMax), self ? moneyValue(self.oopMax) : null),
      rxOopMax: one("rxOopMax", fin.rxOopMode === "separate" ? moneyValue(fin.rxOopMax) : null,
        self && self.rxOopMode === "separate" ? moneyValue(self.rxOopMax) : null),
    };
  }

  // ---------------------------------------------------------------- estimate
  /**
   * Estimate one plan's annual cost.
   * inputs: { enrollmentType, rateCategory, frequency, use:{svc:n}, rx:{cat:n},
   *           allowed:{svc:$}, days:{svc:n}, rxCost:{cat:$}, chargeFactor?, people?,
   *           persons?: [{use, rx}, ...] }
   * use and rx are household counts, assumed spread evenly over the household. persons, when given
   * for a Self Plus One or Self & Family enrollment, replaces them with each person's own counts
   * (Person 1, Person 2, and for Self & Family everyone else together), so per-person deductibles,
   * out-of-pocket maximums and visit limits apply to each person separately.
   * catalog: { services:[{key,label}], rx:[{key,label}] } in processing order.
   */
  function estimate(data, plan, inputs, catalog) {
    const factor = inputs.chargeFactor || 1;
    const prem = premium(data, plan, inputs.enrollmentType, inputs.rateCategory, inputs.frequency);
    const b = plan.benefits.in;
    const fin = b.financial[inputs.enrollmentType];
    const result = {
      planId: plan.id,
      premium: prem,
      lines: [],
      medical: 0,
      rx: 0,
      accountType: b.accountType || "",
      hsaCredit: 0,
      hraCredit: 0,
      deductible: moneyValue(fin.deductible),
      oopMax: moneyValue(fin.oopMax),
      rxOopMax: fin.rxOopMode === "separate" ? moneyValue(fin.rxOopMax) : null,
      rxOopMode: fin.rxOopMode,
      unresolved: [],
      lowConfidence: [],
      assumptions: [],
      flags: { balanceBilling: false, notCovered: [] },
      total: null,
      worstCase: null,
    };
    if (!prem) {
      result.unresolved.push("No premium for the selected enrollment type, rate category and frequency");
      return result;
    }

    // Who used the care. In household mode one accumulator ("hh") stands for everyone, with
    // per-person limits multiplied by the number of people: exact when use is spread evenly.
    const people = inputs.people || PEOPLE_FOR_LIMITS[inputs.enrollmentType] || 1;
    const persons = inputs.enrollmentType !== "Self" && Array.isArray(inputs.persons) && inputs.persons.length ? inputs.persons : null;
    const mult = (p) => (persons ? 1 : people);
    const unitsFor = (kind, key) => (persons
      ? persons.map((x) => Math.max(0, Math.floor((x && x[kind] && x[kind][key]) || 0)))
      : [Math.max(0, Math.floor(inputs[kind][key] || 0))]);
    const personKey = (i) => (persons ? i : "hh");
    const lims = familyLimits(b, inputs.enrollmentType);
    result.limits = lims;

    // Deductible
    const ded = lims.deductible;
    const dedFamily = ded.family === null ? 0 : ded.family;
    let dedUsedHH = 0;
    const dedUsed = {};
    const dedRoom = (p) => {
      let r = dedFamily - dedUsedHH;
      if (ded.perPerson !== null) r = Math.min(r, ded.perPerson * mult(p) - (dedUsed[p] || 0));
      return Math.max(0, r);
    };
    if (fin.deductible.status === "missing") result.assumptions.push("Deductible is blank in the source data; assumed no deductible");
    else if (fin.deductible.status === "unparsed") {
      result.unresolved.push("Deductible could not be read: " + fin.deductible.raw);
    }

    // OOP limits: a household pool for medical (plus drugs when combined) and one for drugs when separate.
    const medOop = result.oopMax;
    const rxOop = result.rxOopMax;
    if (medOop === null) result.assumptions.push("No in-network out-of-pocket maximum in the source data; spending is not capped");
    if (fin.rxOopConfidence === "low")
      result.lowConfidence.push("Prescription out-of-pocket maximum treated as " + fin.rxOopMode + " from source text: " + (fin.rxOopDetails || fin.rxOopMax.raw));
    const medPool = { lim: lims.oopMax, used: 0, by: {} };
    const rxPool = { lim: lims.rxOopMax, used: 0, by: {} };
    const limitUsed = {}, thresholdUsed = {}, sepDedRemaining = {};
    const personCost = {};
    let visitRulesApplied = false;

    const applyOop = (cost, isRx, p) => {
      const pool = isRx && fin.rxOopMode === "separate" ? rxPool : medPool;
      if (pool.lim.family === null) return cost;
      let room = pool.lim.family - pool.used;
      if (pool.lim.perPerson !== null) room = Math.min(room, pool.lim.perPerson * mult(p) - (pool.by[p] || 0));
      const c = Math.min(cost, Math.max(0, room));
      pool.used += c;
      pool.by[p] = (pool.by[p] || 0) + c;
      return c;
    };

    const process = (key, label, compKey, t, unitsBy, chargePerUnit, days, isRx) => {
      const units = unitsBy.reduce((a, n) => a + n, 0);
      const line = {
        service: key, label, component: compKey, units, allowedPerUnit: round2(chargePerUnit), raw: t ? t.raw : "",
        details: t ? t.details : "", towardDeductible: 0, memberCost: 0, basis: "", notes: [], status: "ok",
        override: t ? t.override : null,
      };
      if (!t || t.type === "unresolved" || t.type === "not_applicable") {
        line.status = "unresolved";
        line.notes.push(t ? (t.type === "not_applicable" ? "Source says Not applicable" : t.notes.join("; ")) : "No benefit in source data");
        result.unresolved.push(label + (compKey && compKey !== "visit" ? " (" + compKey + ")" : "") + ": " + (t && t.raw ? t.raw : "no benefit data"));
        result.lines.push(line);
        return;
      }
      if (t.confidence === "low") {
        line.status = "low";
        result.lowConfidence.push(label + ": " + t.raw + (t.details ? " — " + t.details : ""));
      }
      if (t.balanceBilling) result.flags.balanceBilling = true;
      line.notes.push(...t.notes);

      const rule = deductibleRule(t, plan.optionType, key, isRx);
      line.basis = rule.basis;
      const noteRule = (r) => {
        if (r.basis !== "source" && dedFamily - dedUsedHH > 0 && !result.assumptions.includes(r.basis)) result.assumptions.push(r.basis);
      };
      if (t.type !== "nothing" && t.type !== "all") noteRule(rule);
      const afterTerm = t.after ? Object.assign({}, TERM_DEFAULTS, t.after.term) : null;
      const afterRule = afterTerm ? deductibleRule(afterTerm, plan.optionType, key, isRx) : null;
      let overLimit = 0, afterUnits = 0;

      const charge = chargePerUnit;
      const pay = (p, amount) => { line.memberCost += amount; personCost[p] = (personCost[p] || 0) + amount; };
      for (let pi = 0; pi < unitsBy.length; pi++) {
       const p = personKey(pi);
       for (let i = 0; i < unitsBy[pi]; i++) {
        // Visit limit: units beyond the limit (per person, shared across services in a group) are not covered.
        if (t.limit) {
          const g = (t.limit.group || key) + "|" + p;
          const used = limitUsed[g] || 0;
          if (used >= t.limit.units * mult(p)) {
            overLimit++;
            pay(p, charge);
            continue;
          }
          limitUsed[g] = used + 1;
        }
        // Visit threshold: after the first N units (per person, possibly shared) a different cost share applies.
        let eff = t, effRule = rule;
        if (t.after) {
          const g = "after:" + (t.after.group || key) + "|" + p;
          const n = thresholdUsed[g] || 0;
          thresholdUsed[g] = n + 1;
          if (n >= t.after.units * mult(p)) {
            eff = afterTerm; effRule = afterRule; afterUnits++;
            noteRule(afterRule);
          }
        }
        let cost = 0;
        if (eff.type === "nothing") {
          cost = 0;
        } else if (eff.type === "all") {
          // Not covered: member pays the full allowed charge, outside the OOP maximum.
          pay(p, charge);
          continue;
        } else {
          let dedPart = 0;
          const room = effRule.applies ? dedRoom(p) : 0;
          if (room > 0) {
            dedPart = Math.min(charge, room);
            dedUsedHH += dedPart;
            dedUsed[p] = (dedUsed[p] || 0) + dedPart;
            line.towardDeductible += dedPart;
          }
          let rest = charge - dedPart;
          // A separate deductible (e.g. a hospital deductible) is paid before the cost share.
          if (eff.sepDeductible) {
            const k = eff.sepDeductible.key;
            if (sepDedRemaining[k] === undefined) sepDedRemaining[k] = eff.sepDeductible.amount;
            const sp = Math.min(rest, sepDedRemaining[k]);
            sepDedRemaining[k] -= sp;
            dedPart += sp;
            rest -= sp;
            line.towardDeductible += sp;
          }
          if (eff.type === "copay") {
            let copay = eff.amount * (eff.perDay ? Math.max(1, days || 1) : 1);
            if (eff.capPerAdmission != null) copay = Math.min(copay, eff.capPerAdmission);
            // If the deductible consumed part of the charge, the copay applies to the remaining charge.
            cost = dedPart + (rest > 0 ? Math.min(copay, rest) : 0);
          } else if (eff.type === "coinsurance") {
            // A copay charged in addition to coinsurance is paid first; coinsurance applies to the rest.
            let copayPart = 0;
            if (eff.plusCopay) {
              let c = eff.plusCopay.amount * (eff.plusCopay.perDay ? Math.max(1, days || 1) : 1);
              if (eff.plusCopay.capPerAdmission != null) c = Math.min(c, eff.plusCopay.capPerAdmission);
              copayPart = Math.min(c, rest);
            }
            // Coinsurance can have a per-fill or per-visit floor and ceiling, e.g. "40% or $75, whichever is
            // greater" or "30% ($160 maximum)". The floor never exceeds the remaining charge.
            const base = rest - copayPart;
            let coins = eff.rate * base;
            if (eff.minPerUnit !== null) coins = Math.min(base, Math.max(coins, eff.minPerUnit));
            if (eff.maxPerUnit !== null) coins = Math.min(coins, eff.maxPerUnit);
            cost = dedPart + copayPart + coins;
          }
        }
        pay(p, applyOop(cost, isRx, p));
       }
      }
      if (overLimit) {
        visitRulesApplied = true;
        line.notes.push(overLimit + " of " + units + " " + (units === 1 ? "unit is" : "units are") + " over the plan's limit of " + t.limit.units +
          " per person" + (t.limit.group ? " (shared with " + t.limit.group.split("+").filter((k) => k !== key).join(", ") + ")" : "") +
          ": treated as not covered, outside the out-of-pocket maximum");
        result.flags.notCovered.push(label + " beyond the visit limit");
      }
      if (afterUnits) {
        visitRulesApplied = true;
        line.notes.push(afterUnits + " of " + units + " after the first " + t.after.units + " per person" +
          (t.after.group ? " (count shared with other office visits)" : "") + " cost " + Math.round(afterTerm.rate * 100) + "% coinsurance" +
          (afterRule.applies ? " after the deductible" : ""));
      }
      if (t.type === "all") {
        result.flags.notCovered.push(label);
        line.notes.push("Source says member pays all charges: treated as not covered and outside the out-of-pocket maximum");
      }
      line.memberCost = round2(line.memberCost);
      line.towardDeductible = round2(line.towardDeductible);
      if (isRx) result.rx += line.memberCost;
      else result.medical += line.memberCost;
      result.lines.push(line);
    };

    for (const svc of catalog.services) {
      const units = unitsFor("use", svc.key);
      if (!units.some((n) => n > 0)) continue;
      const comps = b.services[svc.key] || {};
      const shares = COMPONENT_SHARES[svc.key];
      const allowed = (inputs.allowed[svc.key] || 0) * factor;
      const days = (inputs.days && inputs.days[svc.key]) || 1;
      const keys = Object.keys(comps);
      if (!keys.length) {
        process(svc.key, svc.label, "", null, units, allowed, days, false);
        continue;
      }
      for (const ck of keys) {
        const share = shares ? shares[ck] : 1;
        process(svc.key, svc.label, ck, term(data, comps[ck]), units, allowed * share, days, false);
      }
    }
    for (const r of catalog.rx) {
      const fills = unitsFor("rx", r.key);
      if (!fills.some((n) => n > 0)) continue;
      const entry = b.rx[r.key];
      const t = entry ? term(data, entry.term) : null;
      process(r.key, r.label, entry ? (entry.tier == null ? entry.label : "Tier " + entry.tier + " " + entry.label) : "", t, fills, (inputs.rxCost[r.key] || 0) * factor, 1, true);
    }

    if (visitRulesApplied && people > 1 && !persons) {
      result.assumptions.push("Per-person visit limits and thresholds assume the household's use is spread evenly over " + people + " people");
    }
    // With household counts, per-person deductibles and out-of-pocket maximums assume an even spread,
    // which gives the highest cost. Say so when concentrated use could have cost less.
    const over = (used, lim) => lim.perPerson !== null && used > lim.perPerson;
    if (!persons && people > 1 && (over(dedUsedHH, ded) || over(medPool.used, medPool.lim) || over(rxPool.used, rxPool.lim))) {
      result.assumptions.push("Per-person deductible and out-of-pocket limits assume the household's use is spread evenly over " + people +
        " people. If one person uses most of the care, these limits can lower the cost; use \u201cSplit by person\u201d to check");
    }
    if (persons && persons.length > 2 && persons.slice(2).some((x) => x && ([x.use, x.rx].some((m) => m && Object.values(m).some((n) => n > 0))))) {
      result.assumptions.push("\u201cEveryone else\u201d is treated as one person for per-person limits; if that use is spread over several people, the estimate may be slightly high");
    }
    if (persons) {
      result.byPerson = persons.map((_, i) => ({
        cost: round2(personCost[i] || 0),
        towardDeductible: round2(dedUsed[i] || 0),
        towardOopMax: round2((medPool.by[i] || 0) + (rxPool.by[i] || 0)),
      }));
    }
    result.medical = round2(result.medical);
    result.rx = round2(result.rx);
    const spend = result.medical + result.rx;

    // Accounts. HSA money belongs to the member and carries over, so it is credited in full.
    // HRA money can only reimburse covered costs, so it is capped at modeled spending.
    const acct = moneyValue(fin.accountAmount);
    if (acct && /savings/i.test(result.accountType)) {
      result.hsaCredit = acct;
    } else if (acct && /reimbursement/i.test(result.accountType)) {
      result.hraCredit = round2(Math.min(acct, spend));
    }
    if (fin.accountFlag) result.lowConfidence.push(fin.accountFlag);

    result.total = round2(prem.annual + spend - result.hsaCredit - result.hraCredit);

    if (medOop !== null && (fin.rxOopMode !== "separate" || rxOop !== null)) {
      const oopTotal = medOop + (fin.rxOopMode === "separate" ? rxOop : 0);
      const hraFull = acct && /reimbursement/i.test(result.accountType) ? acct : 0;
      result.worstCase = round2(prem.annual + oopTotal - result.hsaCredit - Math.min(hraFull, oopTotal));
    }

    result.group = result.unresolved.length ? "insufficient" : result.lowConfidence.length ? "assumptions" : "higher";
    return result;
  }

  // ---------------------------------------------------------------- comparison
  /**
   * Compare all available plans. Returns rows with the user's scenario, a ±50 % allowed-charge range,
   * light/heavy preset totals and the worst case.
   * presetInputs: { light: {use, rx}, heavy: {use, rx} } (already scaled for household size).
   */
  function compare(data, inputs, catalog, presetInputs) {
    const rows = [];
    for (const plan of data.plans) {
      const avail = availability(plan, inputs.location);
      if (avail.status === "no") continue;
      const main = estimate(data, plan, inputs, catalog);
      if (!main.premium) continue;
      const low = estimate(data, plan, Object.assign({}, inputs, { chargeFactor: 0.5 }), catalog);
      const high = estimate(data, plan, Object.assign({}, inputs, { chargeFactor: 1.5 }), catalog);
      const row = { plan, availability: avail, result: main, rangeLow: low.total, rangeHigh: high.total, presets: {} };
      if (presetInputs) {
        for (const [name, p] of Object.entries(presetInputs)) {
          row.presets[name] = estimate(data, plan, Object.assign({}, inputs, { use: p.use, rx: p.rx, persons: null }), catalog).total;
        }
      }
      rows.push(row);
    }
    // Rank stability: rank by total at 0.5x, 1x and 1.5x allowed charges. Plans with unresolved terms
    // ("insufficient") leave those costs out of their totals, so they are not ranked (rank null).
    const ranked = rows.filter((r) => r.result.group !== "insufficient");
    const rankBy = (getter) => {
      const sorted = ranked.slice().sort((a, b) => getter(a) - getter(b));
      const m = new Map();
      sorted.forEach((r, i) => m.set(r.plan.id, i + 1));
      return m;
    };
    const r1 = rankBy((r) => r.result.total), r0 = rankBy((r) => r.rangeLow), r2 = rankBy((r) => r.rangeHigh);
    for (const row of rows) {
      if (row.result.group === "insufficient") {
        row.rank = row.rankMin = row.rankMax = null;
        continue;
      }
      const ranks = [r0.get(row.plan.id), r1.get(row.plan.id), r2.get(row.plan.id)];
      row.rank = r1.get(row.plan.id);
      row.rankMin = Math.min(...ranks);
      row.rankMax = Math.max(...ranks);
    }
    return rows;
  }

  return { ENGINE_VERSION, TERM_DEFAULTS, PEOPLE_FOR_LIMITS, term, availability, countyNeedsZip, premium, deductibleRule, familyLimits, estimate, compare, round2 };
});
