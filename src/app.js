/*
 * FEHB cost comparator UI. Renders with DOM APIs and textContent only: source text is never
 * inserted as HTML. No network requests; browser storage is used only after an explicit
 * "Save on this device" click.
 */
(function () {
  "use strict";
  const E = window.FEHBEngine;
  const A = window.FEHBAssumptions;
  const DATA = JSON.parse(document.getElementById("fehb-data").textContent);
  const CATALOG = { services: A.SERVICES, rx: A.RX };
  const STORAGE_KEY = "fehb-comparator-scenario-v1";
  const SCENARIO_VERSION = 1;
  const MAX_IMPORT_BYTES = 100 * 1024;

  const STATE_NAMES = {
    AK: "Alaska", AL: "Alabama", AR: "Arkansas", AZ: "Arizona", CA: "California", CO: "Colorado", CT: "Connecticut",
    DC: "District of Columbia", DE: "Delaware", FL: "Florida", GA: "Georgia", GU: "Guam", HI: "Hawaii", IA: "Iowa",
    ID: "Idaho", IL: "Illinois", IN: "Indiana", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", MA: "Massachusetts",
    MD: "Maryland", ME: "Maine", MI: "Michigan", MN: "Minnesota", MO: "Missouri", MP: "Northern Mariana Islands",
    MS: "Mississippi", MT: "Montana", NC: "North Carolina", ND: "North Dakota", NE: "Nebraska", NH: "New Hampshire",
    NJ: "New Jersey", NM: "New Mexico", NV: "Nevada", NY: "New York", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
    PA: "Pennsylvania", PR: "Puerto Rico", PW: "Palau", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
    TN: "Tennessee", TX: "Texas", UT: "Utah", VA: "Virginia", VI: "U.S. Virgin Islands", VT: "Vermont",
    WA: "Washington", WI: "Wisconsin", WV: "West Virginia", WY: "Wyoming", AS: "American Samoa",
  };
  const RATE_LABELS = {
    "NP Active": "Active employee (non-Postal)",
    "Annuitant": "Retiree (annuitant)",
    "FDIC": "FDIC employee",
    "Former Spouse Enrollee": "Former spouse enrollee",
    "Temporary Continuation of Coverage (TCC)": "Temporary Continuation of Coverage (TCC)",
  };
  const FREQ_LABELS = { "Biweekly": "Every two weeks (biweekly)", "Every Four weeks": "Every four weeks", "Semi-Monthly": "Twice a month", "Monthly": "Monthly" };
  const GROUP_LABELS = { higher: "Higher confidence", assumptions: "Relies on assumptions", insufficient: "Insufficient data to rank" };

  // ------------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  const money = (v) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }));
  const money2 = (v) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 }));
  const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
  const announce = (msg) => { $("live").textContent = msg; };

  // ------------------------------------------------------------------ state
  const PERSON_LABELS = ["Person 1", "Person 2", "Everyone else"];
  const PEOPLE_COLUMNS = { "Self Plus One": 2, "Self & Family": 3 };
  function emptyPerson() {
    return { use: Object.fromEntries(A.SERVICES.map((s) => [s.key, 0])), rx: Object.fromEntries(A.RX.map((r) => [r.key, 0])) };
  }
  const defaults = A.defaultAssumptions();
  const state = {
    location: { state: "", county: "", zip: "" },
    enrollmentType: "Self",
    rateCategory: "NP Active",
    frequency: "Biweekly",
    use: Object.fromEntries(A.SERVICES.map((s) => [s.key, 0])),
    rx: Object.fromEntries(A.RX.map((r) => [r.key, 0])),
    allowed: Object.assign({}, defaults.allowed),
    days: Object.assign({}, defaults.days),
    rxCost: Object.assign({}, defaults.rxCost),
    // Optional per-person counts (issue #4): Person 1, Person 2 and, for Self & Family, everyone else together.
    split: false,
    splitFill: "even",
    persons: [0, 1, 2].map(() => emptyPerson()),
    acknowledged: false,
    sort: { key: "total", dir: 1 },
    filters: { network: "", optionType: "", hideInsufficient: false },
    selected: new Set(),
  };
  let rows = [];

  // ------------------------------------------------------------------ scenario (de)serialization
  function scenario() {
    return {
      v: SCENARIO_VERSION,
      planYear: DATA.meta.planYear,
      location: Object.assign({}, state.location),
      enrollmentType: state.enrollmentType,
      rateCategory: state.rateCategory,
      frequency: state.frequency,
      use: Object.assign({}, state.use),
      rx: Object.assign({}, state.rx),
      allowed: Object.assign({}, state.allowed),
      days: Object.assign({}, state.days),
      rxCost: Object.assign({}, state.rxCost),
      split: state.split,
      splitFill: state.splitFill,
      persons: splitActive() ? activePersons().map((p) => ({ use: Object.assign({}, p.use), rx: Object.assign({}, p.rx) })) : undefined,
    };
  }

  // ------------------------------------------------------------------ per-person split
  const personColumns = (et) => PEOPLE_COLUMNS[et || state.enrollmentType] || 0;
  const splitActive = () => state.split && personColumns() > 0;
  const activePersons = () => state.persons.slice(0, personColumns());

  /** Share household counts among n people: evenly (remainders to the first people) or all on Person 1. */
  function distribute(use, rx, n, how) {
    const out = [0, 1, 2].map(() => emptyPerson());
    const share = (kind, key, v) => {
      for (let i = 0; i < n; i++) out[i][kind][key] = how === "person1" ? (i === 0 ? v : 0) : Math.floor(v / n) + (i < v % n ? 1 : 0);
    };
    for (const s of A.SERVICES) share("use", s.key, use[s.key] || 0);
    for (const r of A.RX) share("rx", r.key, rx[r.key] || 0);
    return out;
  }

  /** Household counts are the sum of the people's counts while the split is on. */
  function syncTotals() {
    if (!splitActive()) return;
    const ps = activePersons();
    for (const s of A.SERVICES) state.use[s.key] = ps.reduce((a, p) => a + (p.use[s.key] || 0), 0);
    for (const r of A.RX) state.rx[r.key] = ps.reduce((a, p) => a + (p.rx[r.key] || 0), 0);
  }

  /** Fit the people's counts to an enrollment type: fold "everyone else" into Person 2 when going to Self Plus One. */
  function fitPersons(n) {
    if (n === 2) {
      const [, p2, p3] = state.persons;
      for (const s of A.SERVICES) { p2.use[s.key] = (p2.use[s.key] || 0) + (p3.use[s.key] || 0); p3.use[s.key] = 0; }
      for (const r of A.RX) { p2.rx[r.key] = (p2.rx[r.key] || 0) + (p3.rx[r.key] || 0); p3.rx[r.key] = 0; }
    }
  }

  /** Strictly validate an imported scenario; throws with a readable message. */
  function validateScenario(s) {
    const fail = (m) => { throw new Error(m); };
    const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
    if (!isObj(s)) fail("Scenario must be a JSON object.");
    const allowedTop = ["v", "planYear", "location", "enrollmentType", "rateCategory", "frequency", "use", "rx", "allowed", "days", "rxCost", "split", "splitFill", "persons"];
    for (const k of Object.keys(s)) if (!allowedTop.includes(k)) fail("Unexpected property: " + k);
    if (s.v !== SCENARIO_VERSION) fail("Unsupported scenario version.");
    if (s.planYear !== undefined && s.planYear !== DATA.meta.planYear) fail("Scenario is for plan year " + s.planYear + ", but this tool has " + DATA.meta.planYear + " data.");
    const out = scenario();
    if (s.location !== undefined) {
      if (!isObj(s.location)) fail("location must be an object.");
      for (const k of Object.keys(s.location)) if (!["state", "county", "zip"].includes(k)) fail("Unexpected location property: " + k);
      const st = s.location.state || "";
      if (st && !DATA.states[st]) fail("Unknown state code.");
      const co = s.location.county || "";
      if (co && co !== "other" && !(st && DATA.states[st].counties[co])) fail("Unknown county for that state.");
      const zip = s.location.zip || "";
      if (zip && !/^\d{5}$/.test(zip)) fail("ZIP code must be 5 digits.");
      out.location = { state: st, county: co, zip };
    }
    if (s.enrollmentType !== undefined) {
      if (!DATA.enrollmentTypes.includes(s.enrollmentType)) fail("Unknown enrollment type.");
      out.enrollmentType = s.enrollmentType;
    }
    if (s.rateCategory !== undefined) {
      if (!DATA.rateCategories.includes(s.rateCategory)) fail("Unknown rate category.");
      out.rateCategory = s.rateCategory;
    }
    if (s.frequency !== undefined) {
      if (!(DATA.frequencies[out.rateCategory] || []).includes(s.frequency)) fail("Premium frequency is not available for that rate category.");
      out.frequency = s.frequency;
    }
    const numMap = (name, keys, max, integer) => {
      if (s[name] === undefined) return;
      if (!isObj(s[name])) fail(name + " must be an object.");
      for (const [k, v] of Object.entries(s[name])) {
        if (!keys.includes(k)) fail("Unexpected " + name + " entry: " + k);
        if (typeof v !== "number" || !isFinite(v) || v < 0 || v > max || (integer && !Number.isInteger(v))) fail("Invalid value for " + name + "." + k);
        out[name][k] = v;
      }
    };
    const svcKeys = A.SERVICES.map((x) => x.key), rxKeys = A.RX.map((x) => x.key);
    numMap("use", svcKeys, 1000, true);
    numMap("rx", rxKeys, 1000, true);
    numMap("allowed", svcKeys, 10000000, false);
    numMap("days", svcKeys, 365, true);
    numMap("rxCost", rxKeys, 1000000, false);
    out.split = false;
    out.splitFill = "even";
    if (s.split !== undefined) {
      if (typeof s.split !== "boolean") fail("split must be true or false.");
      out.split = s.split;
    }
    if (s.splitFill !== undefined) {
      if (!["even", "person1"].includes(s.splitFill)) fail("splitFill must be \"even\" or \"person1\".");
      out.splitFill = s.splitFill;
    }
    out.persons = [0, 1, 2].map(() => emptyPerson());
    if (s.persons !== undefined) {
      if (!Array.isArray(s.persons) || s.persons.length < 2 || s.persons.length > 3) fail("persons must list 2 or 3 people.");
      s.persons.forEach((p, i) => {
        if (!isObj(p)) fail("Each person must be an object.");
        for (const k of Object.keys(p)) if (!["use", "rx"].includes(k)) fail("Unexpected person property: " + k);
        for (const [kind, keys] of [["use", svcKeys], ["rx", rxKeys]]) {
          if (p[kind] === undefined) continue;
          if (!isObj(p[kind])) fail("persons[" + i + "]." + kind + " must be an object.");
          for (const [k, v] of Object.entries(p[kind])) {
            if (!keys.includes(k)) fail("Unexpected persons[" + i + "]." + kind + " entry: " + k);
            if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1000) fail("Invalid value for persons[" + i + "]." + kind + "." + k);
            out.persons[i][kind][k] = v;
          }
        }
      });
    }
    return out;
  }

  function applyScenario(s) {
    Object.assign(state, {
      location: s.location, enrollmentType: s.enrollmentType, rateCategory: s.rateCategory, frequency: s.frequency,
      use: s.use, rx: s.rx, allowed: s.allowed, days: s.days, rxCost: s.rxCost,
      split: !!s.split, splitFill: s.splitFill || "even", persons: s.persons,
    });
    if (personColumns() === 2) fitPersons(2);
    syncTotals();
    renderCircumstances();
    renderUse();
    update();
  }

  function encodeHash() {
    const json = JSON.stringify(scenario());
    return "#s=" + btoa(unescape(encodeURIComponent(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decodeHash(hash) {
    const m = /^#s=([A-Za-z0-9_-]+)$/.exec(hash);
    if (!m || m[1].length > MAX_IMPORT_BYTES) return null;
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(b64))));
  }

  // ------------------------------------------------------------------ step 1: circumstances
  function option(value, label, selected) {
    return h("option", { value, selected: selected ? true : null }, label);
  }

  function renderCircumstances() {
    const st = $("in-state");
    clear(st).append(option("", "Choose a state or territory", !state.location.state));
    Object.keys(DATA.states).sort((a, b) => (STATE_NAMES[a] || a).localeCompare(STATE_NAMES[b] || b))
      .forEach((code) => st.append(option(code, (STATE_NAMES[code] || code) + " (" + code + ")", code === state.location.state)));

    const co = $("in-county");
    clear(co);
    const counties = state.location.state ? DATA.states[state.location.state].counties : {};
    co.disabled = !state.location.state;
    co.append(option("", state.location.state ? "Choose a county" : "Choose a state first", !state.location.county));
    for (const [fips, name] of Object.entries(counties)) co.append(option(fips, name, fips === state.location.county));
    if (state.location.state) co.append(option("other", "My county isn't listed", state.location.county === "other"));

    const needsZip = E.countyNeedsZip(DATA, state.location.state, state.location.county);
    $("zip-field").hidden = !needsZip;
    $("in-zip").value = state.location.zip || "";

    const et = $("in-enrollment");
    clear(et);
    DATA.enrollmentTypes.forEach((t) => et.append(option(t, t, t === state.enrollmentType)));

    const rc = $("in-rate");
    clear(rc);
    DATA.rateCategories.forEach((c) => rc.append(option(c, RATE_LABELS[c] || c, c === state.rateCategory)));

    const fr = $("in-frequency");
    clear(fr);
    const freqs = DATA.frequencies[state.rateCategory] || [];
    if (!freqs.includes(state.frequency)) state.frequency = freqs[0];
    freqs.forEach((f) => fr.append(option(f, FREQ_LABELS[f] || f, f === state.frequency)));
  }

  function bindCircumstances() {
    $("in-state").addEventListener("change", (e) => {
      state.location = { state: e.target.value, county: "", zip: "" };
      renderCircumstances();
      update();
    });
    $("in-county").addEventListener("change", (e) => {
      state.location.county = e.target.value;
      state.location.zip = "";
      renderCircumstances();
      update();
    });
    $("in-zip").addEventListener("input", (e) => {
      const v = e.target.value.replace(/\D/g, "").slice(0, 5);
      if (v !== e.target.value) e.target.value = v;
      state.location.zip = v.length === 5 ? v : "";
      update();
    });
    $("in-enrollment").addEventListener("change", (e) => changeEnrollment(e.target.value));
    $("in-rate").addEventListener("change", (e) => { state.rateCategory = e.target.value; renderCircumstances(); update(); });
    $("in-frequency").addEventListener("change", (e) => { state.frequency = e.target.value; update(); });
  }

  // ------------------------------------------------------------------ step 2: healthcare use
  function numInput(id, value, label, onChange, opts) {
    const o = opts || {};
    const inp = h("input", {
      id, type: "number", inputmode: o.decimal ? "decimal" : "numeric", min: "0", max: String(o.max || 1000),
      step: o.decimal ? "any" : "1", value: String(value), "aria-label": label, class: o.money ? "money" : "count",
    });
    inp.addEventListener("input", () => {
      const n = Number(inp.value);
      const ok = inp.value !== "" && isFinite(n) && n >= 0 && n <= (o.max || 1000) && (o.decimal || Number.isInteger(n));
      inp.setAttribute("aria-invalid", ok ? "false" : "true");
      if (ok) { onChange(n); update(); }
    });
    return inp;
  }

  // Where a default dollar amount (and default days per stay) came from.
  function basisNote(b, daysBasis) {
    if (!b) return null;
    let text = "Default: " + A.describeBasis(b, true);
    if (daysBasis) text += " Days per stay: " + (daysBasis.kind === "author" ? "author's estimate. " + daysBasis.note : A.describeBasis(daysBasis, false));
    return h("span", { class: "basis" + (b.kind === "author" ? " author" : "") }, text);
  }

  function renderSources() {
    const list = clear($("assumption-sources"));
    for (const id of Object.keys(A.SOURCES)) {
      const src = A.SOURCES[id];
      list.append(h("li", null, h("strong", null, src.short + ": "), src.publisher + ", \u201c" + src.title + ",\u201d published " + src.published + ". Data: " + src.data + ". ",
        h("a", { href: src.url, rel: "noopener noreferrer", target: "_blank" }, src.url)));
    }
    const mi = A.PRICE_INDEXES.medical, di = A.PRICE_INDEXES.drugs;
    list.append(h("li", null, h("strong", null, "Price adjustment: "), "medical prices are converted to " + mi.baseYear + " dollars with the " + mi.name + " (series " + mi.series +
      "), and drug costs with the " + di.name + " (series " + di.series + "). Source: U.S. Bureau of Labor Statistics, via FRED (Federal Reserve Bank of St. Louis)."));
  }

  // Count cells: one household count, or one per person plus a total while the split is on.
  function countCells(kind, key, label, what) {
    if (!splitActive()) {
      return [h("td", null, numInput(kind + "-" + key, state[kind][key], label + ": " + what, (n) => { state[kind][key] = n; }))];
    }
    const total = h("td", { class: "num total", id: kind + "-total-" + key }, String(state[kind][key] || 0));
    const cells = activePersons().map((p, i) => h("td", null, numInput(kind + "-" + key + "-p" + (i + 1), p[kind][key] || 0,
      PERSON_LABELS[i] + ", " + label + ": " + what, (n) => { p[kind][key] = n; syncTotals(); total.textContent = String(state[kind][key]); })));
    return [...cells, total];
  }

  function countHeads(what) {
    if (!splitActive()) return [h("th", { scope: "col" }, what)];
    return [...activePersons().map((_, i) => h("th", { scope: "col" }, PERSON_LABELS[i])), h("th", { scope: "col" }, "Household total")];
  }

  function renderSplitControls() {
    const n = personColumns();
    $("split-controls").hidden = !n;
    $("in-split").checked = state.split;
    $("in-split-fill").value = state.splitFill;
    $("split-fill-field").hidden = !splitActive();
    $("split-hint").textContent = n === 3
      ? "Count each person's use separately: Person 1, Person 2 and everyone else together. No names or other details are needed."
      : "Count each person's use separately: Person 1 and Person 2. No names or other details are needed.";
  }

  function renderUse() {
    renderSplitControls();
    clear($("use-head")).append(h("th", { scope: "col" }, "Service"), ...countHeads("Number per year"), h("th", { scope: "col" }, "Unit"),
      h("th", { scope: "col" }, "Assumed allowed charge ($)"), h("th", { scope: "col" }, "Days per stay"));
    clear($("rx-head")).append(h("th", { scope: "col" }, "Drug category"), ...countHeads("Fills per year"), h("th", { scope: "col" }, "Assumed cost per fill ($)"));
    const body = clear($("use-body"));
    for (const s of A.SERVICES) {
      body.append(h("tr", null,
        h("th", { scope: "row" }, h("span", { class: "svc" }, s.label), s.help ? h("span", { class: "help" }, s.help) : null, basisNote(s.basis, s.daysBasis)),
        ...countCells("use", s.key, s.label, "number per year"),
        h("td", null, h("span", { class: "unit" }, "per " + s.unit)),
        h("td", null, numInput("allowed-" + s.key, state.allowed[s.key], s.label + ": assumed allowed charge per " + s.unit, (n) => { state.allowed[s.key] = n; }, { money: true, decimal: true, max: 10000000 })),
        h("td", null, s.days ? numInput("days-" + s.key, state.days[s.key], s.label + ": days per " + s.unit, (n) => { state.days[s.key] = n; }, { max: 365 }) : h("span", { class: "muted" }, "—")),
      ));
    }
    const rxBody = clear($("rx-body"));
    for (const r of A.RX) {
      rxBody.append(h("tr", null,
        h("th", { scope: "row" }, h("span", { class: "svc" }, r.label), r.help ? h("span", { class: "help" }, r.help) : null, basisNote(r.basis)),
        ...countCells("rx", r.key, r.label, "fills per year"),
        h("td", null, numInput("rxcost-" + r.key, state.rxCost[r.key], r.label + ": assumed cost per fill", (n) => { state.rxCost[r.key] = n; }, { money: true, decimal: true, max: 1000000 })),
      ));
    }
  }

  const PRESET_NAMES = ["light", "typical", "heavy"];
  const sameCounts = (a, b) => Object.keys(b).every((k) => (a[k] || 0) === (b[k] || 0)) && Object.keys(a).every((k) => (a[k] || 0) === (b[k] || 0));
  const isEmpty = () => A.SERVICES.every((s) => !state.use[s.key]) && A.RX.every((r) => !state.rx[r.key]);

  /** Name of the preset the current counts equal for an enrollment type, or null if the user edited them. */
  function activePreset(enrollmentType) {
    if (isEmpty()) return "clear";
    return PRESET_NAMES.find((n) => {
      const p = A.presetFor(n, enrollmentType);
      if (!sameCounts(state.use, p.use) || !sameCounts(state.rx, p.rx)) return false;
      if (!splitActive()) return true;
      // With the split on, the preset is still "active" only if the people's counts are its standard split.
      const d = distribute(p.use, p.rx, personColumns(), state.splitFill);
      return activePersons().every((x, i) => sameCounts(x.use, d[i].use) && sameCounts(x.rx, d[i].rx));
    }) || null;
  }

  /** Set household counts; while the split is on, share them among the people as chosen. */
  function setCounts(use, rx) {
    state.use = Object.assign({}, use);
    state.rx = Object.assign({}, rx);
    if (splitActive()) state.persons = distribute(use, rx, personColumns(), state.splitFill);
  }

  function syncPresetUi() {
    const active = activePreset(state.enrollmentType);
    document.querySelectorAll("[data-preset]").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-preset") === active)));
    const note = $("use-note");
    if (active && active !== "clear") note.textContent = "Showing the " + A.PRESETS[active].label.toLowerCase() + " for " + state.enrollmentType +
      (splitActive() ? (state.splitFill === "person1" ? ", all on Person 1" : ", spread evenly") : "") + ". Counts rescale automatically if you change enrollment type.";
    else if (active === "clear") note.textContent = "";
    else note.textContent = "You've edited these counts, so they won't rescale when you change enrollment type. Choose a preset to start over.";
  }

  function changeEnrollment(next) {
    const preset = activePreset(state.enrollmentType);
    const wasSplit = splitActive();
    state.enrollmentType = next;
    if (preset && preset !== "clear") {
      const p = A.presetFor(preset, next);
      setCounts(p.use, p.rx);
      announce(A.PRESETS[preset].label + " counts updated for " + next);
    } else if (splitActive()) {
      if (!wasSplit) state.persons = distribute(state.use, state.rx, personColumns(), state.splitFill);
      else if (personColumns() === 2) fitPersons(2);
      syncTotals();
    }
    renderUse();
    update();
  }

  function loadPreset(name) {
    if (name === "clear") {
      setCounts(emptyPerson().use, emptyPerson().rx);
    } else {
      const p = A.presetFor(name, state.enrollmentType);
      setCounts(p.use, p.rx);
    }
    renderUse();
    update();
    announce(name === "clear" ? "Scenario cleared" : A.PRESETS[name].label + " loaded");
  }

  function resetAssumptions() {
    const d = A.defaultAssumptions();
    state.allowed = d.allowed; state.days = d.days; state.rxCost = d.rxCost;
    renderUse();
    update();
    announce("Default cost assumptions restored");
  }

  // ------------------------------------------------------------------ step 3: results
  const COLUMNS = [
    { key: "plan", label: "Plan and option", sort: (r) => r.plan.carrierName + " " + r.plan.optionName },
    { key: "premium", label: "Annual premium", sort: (r) => r.result.premium.annual, num: true },
    { key: "care", label: "Est. medical + drug cost", sort: (r) => r.result.medical + r.result.rx, num: true },
    { key: "account", label: "Account credit", sort: (r) => r.result.hsaCredit + r.result.hraCredit, num: true },
    { key: "total", label: "Net estimate", sort: (r) => r.result.total, num: true },
    { key: "range", label: "If charges are ±50%", sort: (r) => r.rangeHigh - r.rangeLow, num: true },
    { key: "light", label: "Light year", sort: (r) => r.presets.light, num: true },
    { key: "heavy", label: "Heavy year", sort: (r) => r.presets.heavy, num: true },
    { key: "worst", label: "Worst case", sort: (r) => (r.result.worstCase === null ? Infinity : r.result.worstCase), num: true },
    { key: "confidence", label: "Confidence", sort: (r) => ({ higher: 0, assumptions: 1, insufficient: 2 })[r.result.group] * 1000 + r.result.unresolved.length },
  ];

  function inputs() {
    return Object.assign(scenario(), { location: state.location, persons: splitActive() ? activePersons() : null });
  }

  function update() {
    syncPresetUi();
    const loc = state.location;
    const status = $("eligible-status");
    if (!loc.state) {
      rows = [];
      status.textContent = "Choose a state or territory to see available plans.";
      renderResults();
      return;
    }
    rows = E.compare(DATA, inputs(), CATALOG, {
      light: A.presetFor("light", state.enrollmentType),
      heavy: A.presetFor("heavy", state.enrollmentType),
    });
    const yes = rows.filter((r) => r.availability.status === "yes").length;
    const maybe = rows.length - yes;
    status.textContent = yes + " plan option" + (yes === 1 ? "" : "s") + " available" +
      (maybe ? ", plus " + maybe + " that may be available (enter a ZIP code to confirm)" : "") + ".";
    for (const id of Array.from(state.selected)) if (!rows.some((r) => r.plan.id === id)) state.selected.delete(id);
    renderResults();
  }

  function sortedRows() {
    const col = COLUMNS.find((c) => c.key === state.sort.key) || COLUMNS[4];
    const f = state.filters;
    return rows
      .filter((r) => (!f.network || r.plan.networkType === f.network) && (!f.optionType || r.plan.optionType === f.optionType) && (!f.hideInsufficient || r.result.group !== "insufficient"))
      .sort((a, b) => {
        // Unranked plans (insufficient data) stay after ranked ones when sorting by a cost, in either direction.
        if (col.num) {
          const ua = a.result.group === "insufficient", ub = b.result.group === "insufficient";
          if (ua !== ub) return ua ? 1 : -1;
        }
        const x = col.sort(a), y = col.sort(b);
        const c = typeof x === "string" ? x.localeCompare(y) : x - y;
        return c * state.sort.dir || a.result.total - b.result.total;
      });
  }

  function renderResults() {
    const prevScroll = $("results-scroll");
    const keep = prevScroll ? { left: prevScroll.scrollLeft, top: prevScroll.scrollTop } : null;
    const wrap = clear($("results"));
    $("results-actions").hidden = !rows.length || !state.acknowledged;
    if (!state.acknowledged) {
      wrap.append(h("p", { class: "callout" }, "Read and accept the notice at the top of the page to see results."));
      return;
    }
    if (!state.location.state) return;
    if (!rows.length) {
      wrap.append(h("p", { class: "callout" }, "No plans are available for the selected location and enrollment. Check the county and ZIP code."));
      return;
    }
    const list = sortedRows();
    const table = h("table", { class: "results" },
      h("caption", null, "Estimated " + DATA.meta.planYear + " annual cost, " + state.enrollmentType + ", " + (RATE_LABELS[state.rateCategory] || state.rateCategory) +
        ". Showing " + list.length + " of " + rows.length + " plans. Lower is better."),
    );
    const headRow = h("tr");
    for (const c of COLUMNS) {
      const active = state.sort.key === c.key;
      headRow.append(h("th", { scope: "col", class: c.num ? "num" : c.key === "plan" ? "plan-col" : null, "aria-sort": active ? (state.sort.dir > 0 ? "ascending" : "descending") : "none" },
        h("button", { type: "button", class: "sort", onclick: () => {
          state.sort = { key: c.key, dir: active ? -state.sort.dir : 1 };
          renderResults();
          announce("Sorted by " + c.label + (state.sort.dir > 0 ? ", ascending" : ", descending"));
        } }, c.label, h("span", { "aria-hidden": "true", class: "arrow" }, active ? (state.sort.dir > 0 ? " ▲" : " ▼") : ""))));
    }
    table.append(h("thead", null, headRow));
    const tbody = h("tbody");
    for (const r of list) {
      const res = r.result;
      const cb = h("input", { type: "checkbox", "aria-label": "Compare " + r.plan.carrierName + " " + r.plan.optionName, checked: state.selected.has(r.plan.id) ? true : null });
      cb.addEventListener("change", () => {
        if (cb.checked) state.selected.add(r.plan.id); else state.selected.delete(r.plan.id);
        renderCompare();
      });
      const name = h("button", { type: "button", class: "linklike", onclick: () => openDetail(r) }, r.plan.carrierName + " — " + r.plan.optionName);
      const tags = h("span", { class: "tags" },
        h("span", { class: "tag" }, r.plan.networkType),
        h("span", { class: "tag" }, r.plan.optionType),
        res.group === "insufficient" ? h("span", { class: "tag bad" }, "Insufficient data: not ranked") : null,
        r.availability.status === "maybe" ? h("span", { class: "tag warn" }, "May be available") : null,
        res.flags.balanceBilling ? h("span", { class: "tag" }, "Balance billing possible") : null);
      tbody.append(h("tr", { class: "grp-" + res.group },
        h("th", { scope: "row", class: "plan-col" }, h("span", { class: "plan-name" }, cb, name), h("span", { class: "code" }, "Enrollment code " + res.premium.enrollmentCode), tags),
        h("td", { class: "num" }, money(res.premium.annual), h("span", { class: "sub" }, money2(res.premium.perPeriod) + " × " + res.premium.periods)),
        h("td", { class: "num" }, money(res.medical + res.rx)),
        h("td", { class: "num" }, res.hsaCredit ? "−" + money(res.hsaCredit) + " HSA" : res.hraCredit ? "−" + money(res.hraCredit) + " HRA" : "—"),
        r.rank === null
          ? h("td", { class: "num strong unranked" }, money(res.total) + "+",
            h("span", { class: "sub bad" }, "Not ranked: " + res.unresolved.length + " cost" + (res.unresolved.length === 1 ? "" : "s") + " unknown"))
          : h("td", { class: "num strong" }, money(res.total), h("span", { class: "sub" }, "Rank #" + r.rank)),
        h("td", { class: "num" }, money(r.rangeLow) + " – " + money(r.rangeHigh),
          h("span", { class: "sub" }, r.rank === null ? "Not ranked" : r.rankMin === r.rankMax ? "Rank steady" : "Rank #" + r.rankMin + "–#" + r.rankMax)),
        h("td", { class: "num" }, money(r.presets.light)),
        h("td", { class: "num" }, money(r.presets.heavy)),
        h("td", { class: "num" }, res.worstCase === null ? "Not bounded by available data" : money(res.worstCase)),
        h("td", null, h("span", { class: "conf conf-" + res.group }, GROUP_LABELS[res.group]),
          res.unresolved.length ? h("span", { class: "sub" }, res.unresolved.length + " unresolved") : null,
          res.lowConfidence.length ? h("span", { class: "sub" }, res.lowConfidence.length + " low-confidence") : null),
      ));
    }
    table.append(tbody);
    const unrankedRows = list.filter((r) => r.result.group === "insufficient");
    const unranked = unrankedRows.length;
    if (unranked) {
      const missing = Array.from(new Set(unrankedRows.flatMap((r) => r.result.unresolved.map((u) => u.split(":")[0]))));
      wrap.append(h("p", { class: "callout bad", role: "note" },
        h("strong", null, unranked + " plan" + (unranked === 1 ? " has" : "s have") + " insufficient data. "),
        "The source data has no usable benefit for " + missing.join(", ").toLowerCase() + " in your scenario, so " +
        (unranked === 1 ? "its total leaves" : "their totals leave") + " that cost out and may be far too low. " + (unranked === 1 ? "It is" : "They are") +
        " listed after the ranked plans, marked \u201cNot ranked\u201d. Open a plan to see which costs are unknown, or use \u201cHide plans with insufficient data\u201d above."));
    }
    const box = h("div", { id: "results-scroll", class: "table-scroll results-scroll", tabindex: "0", role: "region", "aria-label": "Results table (scrolls in both directions)" }, table);
    wrap.append(box);
    if (keep) { box.scrollLeft = keep.left; box.scrollTop = keep.top; }
    renderCompare();
  }

  // ------------------------------------------------------------------ breakdown / detail
  // Marks a benefit term that was corrected by manual review against the plan brochure.
  function overrideBadge(o) {
    if (!o) return null;
    return h("span", { class: "sub override" },
      h("span", { class: "tag good", title: o.note }, "Corrected from brochure"), " " + o.citation,
      o.url ? [" · ", h("a", { href: o.url, rel: "noopener noreferrer", target: "_blank" }, "open brochure")] : null);
  }

  /** A deductible, OOP maximum or account amount corrected from the brochure: badge, workbook value and citation. */
  function amountBadge(f) {
    if (!f || !f.override) return null;
    return [overrideBadge(f.override), h("span", { class: "sub" }, "The source workbook lists " + (f.raw || "nothing") + ".")];
  }

  /** How a family deductible or out-of-pocket maximum applies to each person (methodology §3.2). */
  function familyNote(l) {
    if (!l || l.mode === "self" || l.family === null) return null;
    let text;
    if (l.mode === "aggregate") text = "Aggregate: the whole family amount must be met, by one person or several, before it is satisfied for anyone.";
    else if (l.perPerson !== null) text = "Embedded: no one person pays more than " + money2(l.perPerson) + "; the family amount stops everyone.";
    else text = "Family amount only: it equals or is below the per-person amount.";
    const r = l.rule;
    return h("span", { class: "sub" }, text, r ? [" ", h("span", { class: "tag good", title: r.note }, "From brochure"), " " + r.citation,
      r.url ? [" · ", h("a", { href: r.url, rel: "noopener noreferrer", target: "_blank" }, "open brochure")] : null] : null);
  }

  function breakdownTable(r) {
    const res = r.result;
    const t = h("table", { class: "breakdown" },
      h("thead", null, h("tr", null,
        h("th", { scope: "col" }, "Item"), h("th", { scope: "col" }, "Benefit (source text)"), h("th", { scope: "col", class: "num" }, "Units"),
        h("th", { scope: "col", class: "num" }, "Allowed each"), h("th", { scope: "col", class: "num" }, "To deductible"), h("th", { scope: "col", class: "num" }, "You pay"))));
    const tb = h("tbody");
    tb.append(h("tr", null, h("th", { scope: "row" }, "Premium"), h("td", null, money2(res.premium.perPeriod) + " per period × " + res.premium.periods + " periods"), h("td"), h("td"), h("td"), h("td", { class: "num" }, money2(res.premium.annual))));
    for (const l of res.lines) {
      tb.append(h("tr", { class: l.status !== "ok" ? "line-" + l.status : null },
        h("th", { scope: "row" }, l.label, l.component && !["visit", "test", "scan", "item"].includes(l.component) ? h("span", { class: "sub" }, l.component) : null),
        h("td", null, l.raw || "—", l.details ? h("span", { class: "sub" }, l.details) : null, overrideBadge(l.override),
          l.basis && l.basis !== "source" ? h("span", { class: "sub assume" }, l.basis) : null,
          ...l.notes.map((n) => h("span", { class: "sub note" }, n))),
        h("td", { class: "num" }, String(l.units)),
        h("td", { class: "num" }, money2(l.allowedPerUnit)),
        h("td", { class: "num" }, l.towardDeductible ? money2(l.towardDeductible) : "—"),
        h("td", { class: "num" }, l.status === "unresolved" ? "Not calculated" : money2(l.memberCost))));
    }
    if (res.hsaCredit) tb.append(h("tr", null, h("th", { scope: "row" }, "HSA contribution"), h("td", null, "Plan deposit into your Health Savings Account (yours to keep)"), h("td"), h("td"), h("td"), h("td", { class: "num" }, "−" + money2(res.hsaCredit))));
    if (res.hraCredit) tb.append(h("tr", null, h("th", { scope: "row" }, "HRA credit"), h("td", null, "Health Reimbursement Arrangement, limited to your modeled costs"), h("td"), h("td"), h("td"), h("td", { class: "num" }, "−" + money2(res.hraCredit))));
    t.append(tb, h("tfoot", null, h("tr", null, h("th", { scope: "row", colspan: "5" }, "Net estimated annual cost"), h("td", { class: "num strong" }, money2(res.total)))));
    return t;
  }

  function openDetail(r) {
    const p = r.plan, res = r.result;
    const fin = p.benefits.in.financial[state.enrollmentType];
    const dlg = $("detail");
    const body = clear($("detail-body"));
    $("detail-title").textContent = p.carrierName + " — " + p.optionName;
    const fmtField = (f) => (f.status === "amount" ? money2(f.value) : f.status === "na" ? "Not applicable" : f.status === "missing" ? "Not listed" : f.raw);
    body.append(
      h("p", { class: "muted" }, [p.planName, "Plan code " + p.planCode, "Enrollment code " + res.premium.enrollmentCode, p.brochureNumber ? "Brochure " + p.brochureNumber : null, p.networkType, p.optionType].filter(Boolean).join(" · ")),
      h("p", null, r.availability.reason),
      h("h3", null, "Cost breakdown"),
      h("div", { class: "table-scroll" }, breakdownTable(r)),
      h("h3", null, "Deductible, limits and account (" + state.enrollmentType + ", in-network)"),
      h("dl", { class: "facts" },
        h("dt", null, "Deductible"), h("dd", null, fmtField(fin.deductible), amountBadge(fin.deductible), familyNote(res.limits && res.limits.deductible)),
        h("dt", null, "Out-of-pocket maximum"), h("dd", null, fmtField(fin.oopMax), amountBadge(fin.oopMax), familyNote(res.limits && res.limits.oopMax)),
        h("dt", null, "Prescription out-of-pocket maximum"), h("dd", null, fmtField(fin.rxOopMax) + " — treated as " + fin.rxOopMode + (fin.rxOopDetails ? " (" + fin.rxOopDetails + ")" : ""), amountBadge(fin.rxOopMax), overrideBadge(fin.rxOopRule)),
        h("dt", null, "Account"), h("dd", null, p.benefits.in.accountType ? p.benefits.in.accountType + ": " + fmtField(fin.accountAmount) : "None", amountBadge(fin.accountAmount)),
        h("dt", null, "Worst case (premium + limits − account)"), h("dd", null, res.worstCase === null ? "Not bounded by available data" : money2(res.worstCase))),
    );
    if (res.byPerson) {
      body.append(h("h3", null, "By person"), h("div", { class: "table-scroll" }, h("table", { class: "breakdown" },
        h("thead", null, h("tr", null, h("th", { scope: "col" }, "Person"), h("th", { scope: "col", class: "num" }, "Toward deductible"),
          h("th", { scope: "col", class: "num" }, "Toward out-of-pocket maximum"), h("th", { scope: "col", class: "num" }, "You pay (medical + drugs)"))),
        h("tbody", null, res.byPerson.map((x, i) => h("tr", null, h("th", { scope: "row" }, PERSON_LABELS[i]),
          h("td", { class: "num" }, money2(x.towardDeductible)), h("td", { class: "num" }, money2(x.towardOopMax)), h("td", { class: "num" }, money2(x.cost))))))));
    }
    const listSection = (title, items, cls) => items.length ? [h("h3", null, title), h("ul", { class: cls }, items.map((x) => h("li", null, x)))] : [];
    body.append(...listSection("Unresolved terms (not included in the total)", res.unresolved, "warn-list"));
    body.append(...listSection("Low-confidence terms", res.lowConfidence, "warn-list"));
    body.append(...listSection("Assumptions used", res.assumptions, ""));
    if (res.flags.notCovered.length) body.append(...listSection("Treated as not covered in-network", res.flags.notCovered, ""));

    // Benefit language, in- and out-of-network
    const bt = h("table", { class: "breakdown" }, h("thead", null, h("tr", null, h("th", { scope: "col" }, "Service"), h("th", { scope: "col" }, "In-network"), h("th", { scope: "col" }, "Out-of-network"))));
    const tb = h("tbody");
    const cell = (ref) => {
      const t = E.term(DATA, ref);
      return t ? h("td", null, t.raw || "—", t.details ? h("span", { class: "sub" }, t.details) : null, overrideBadge(t.override)) : h("td", null, "—");
    };
    for (const s of A.SERVICES) {
      const ci = p.benefits.in.services[s.key] || {}, co = p.benefits.out.services[s.key] || {};
      for (const ck of Object.keys(ci)) tb.append(h("tr", null, h("th", { scope: "row" }, s.label + (Object.keys(ci).length > 1 ? " (" + ck + ")" : "")), cell(ci[ck]), cell(co[ck])));
    }
    for (const rx of A.RX) {
      const ei = p.benefits.in.rx[rx.key], eo = p.benefits.out.rx[rx.key];
      tb.append(h("tr", null, h("th", { scope: "row" }, rx.label), ei ? cell(ei.term) : h("td", null, "No tier in this category"), eo ? cell(eo.term) : h("td", null, "—")));
    }
    bt.append(tb);
    body.append(h("h3", null, "Benefit language from the source data"), h("div", { class: "table-scroll" }, bt));
    body.append(h("p", { class: "muted" }, "Drug tiers as listed: " + p.benefits.in.rxTiers.filter(Boolean).join(" | ") + ". Mail-order pharmacy: " + (p.benefits.in.mailOrder || "not listed") + "."));

    const info = Object.entries(p.benefits.in.info || {});
    if (info.length) {
      const dl = h("dl", { class: "facts" });
      for (const [k, [v, d]] of info) dl.append(h("dt", null, k), h("dd", null, v + (d ? " — " + d : "")));
      body.append(h("h3", null, "Other coverage (information only, not in the estimate)"), dl);
    }
    const links = [["Carrier website", p.links.carrier], ["Summary of Benefits and Coverage", p.links.sbc], ["Provider directory", p.links.providerDirectory], ["Drug formulary", p.links.formulary]].filter(([, u]) => /^https?:\/\//i.test(u || ""));
    body.append(h("h3", null, "References (need internet access)"),
      h("ul", null, links.map(([l, u]) => h("li", null, l + ": ", h("a", { href: u, rel: "noopener noreferrer", target: "_blank" }, u))),
        p.phone ? h("li", null, "Phone: " + p.phone) : null));
    dlg.showModal();
  }

  // ------------------------------------------------------------------ side-by-side
  function renderCompare() {
    const wrap = clear($("compare"));
    const sel = rows.filter((r) => state.selected.has(r.plan.id));
    $("compare-section").hidden = sel.length < 2;
    if (sel.length < 2) return;
    const fields = [
      ["Annual premium", (r) => money(r.result.premium.annual)],
      ["Deductible", (r) => money(r.result.deductible)],
      ["Out-of-pocket maximum", (r) => r.result.oopMax === null ? "None listed" : money(r.result.oopMax)],
      ["Est. medical cost", (r) => money(r.result.medical)],
      ["Est. drug cost", (r) => money(r.result.rx)],
      ["Account credit", (r) => money(r.result.hsaCredit + r.result.hraCredit)],
      ["Net estimate", (r) => r.rank === null ? money(r.result.total) + "+ (not ranked: " + r.result.unresolved.length + " unknown)" : money(r.result.total)],
      ["If charges are ±50%", (r) => money(r.rangeLow) + " – " + money(r.rangeHigh)],
      ["Light year", (r) => money(r.presets.light)],
      ["Heavy year", (r) => money(r.presets.heavy)],
      ["Worst case", (r) => r.result.worstCase === null ? "Not bounded" : money(r.result.worstCase)],
      ["Confidence", (r) => GROUP_LABELS[r.result.group]],
    ];
    const t = h("table", { class: "compare" },
      h("caption", null, "Side-by-side comparison of " + sel.length + " plans"),
      h("thead", null, h("tr", null, h("td"), ...sel.map((r) => h("th", { scope: "col" }, r.plan.carrierName + " — " + r.plan.optionName)))),
      h("tbody", null, fields.map(([label, fn]) => h("tr", null, h("th", { scope: "row" }, label), ...sel.map((r) => h("td", { class: "num" }, fn(r)))))));
    wrap.append(h("div", { class: "table-scroll" }, t));
  }

  // ------------------------------------------------------------------ printable report
  // A structured report built just before printing (Print button or the browser's own print command).
  // It is hidden on screen; print styles show only it.
  const REPORT_DETAIL_MAX = 10;

  function locationText() {
    const loc = state.location;
    if (!loc.state) return "Not chosen";
    const counties = DATA.states[loc.state] ? DATA.states[loc.state].counties : {};
    const county = loc.county === "other" ? "County not listed (statewide and nationwide plans)" : counties[loc.county] ? counties[loc.county] + " County" : "County not chosen";
    return [(STATE_NAMES[loc.state] || loc.state), county, loc.zip ? "ZIP " + loc.zip : null].filter(Boolean).join(" · ");
  }

  function reportTable(caption, head, body, opts) {
    return h("table", { class: "report-table" + (opts && opts.cls ? " " + opts.cls : "") },
      caption ? h("caption", null, caption) : null,
      h("thead", null, h("tr", null, head.map(([label, num]) => h("th", { scope: "col", class: num ? "num" : null }, label)))),
      h("tbody", null, body));
  }

  function reportScenario() {
    const persons = splitActive() ? activePersons() : null;
    const personHead = persons ? persons.map((_, i) => [PERSON_LABELS[i], true]) : [];
    const facts = h("dl", { class: "facts" },
      h("dt", null, "Location"), h("dd", null, locationText()),
      h("dt", null, "Enrollment"), h("dd", null, state.enrollmentType),
      h("dt", null, "Premium category"), h("dd", null, RATE_LABELS[state.rateCategory] || state.rateCategory),
      h("dt", null, "Pay frequency"), h("dd", null, FREQ_LABELS[state.frequency] || state.frequency),
      h("dt", null, "Starting point"), h("dd", null, (() => { const pr = activePreset(state.enrollmentType); return pr === "clear" ? "No use entered" : pr ? "“" + pr[0].toUpperCase() + pr.slice(1) + "” preset" : "Custom counts"; })()));
    const svc = A.SERVICES.filter((x) => (state.use[x.key] || 0) > 0).map((x) => h("tr", null,
      h("th", { scope: "row" }, x.label),
      persons ? persons.map((pp) => h("td", { class: "num" }, String(pp.use[x.key] || 0))) : null,
      h("td", { class: "num" }, String(state.use[x.key])),
      h("td", { class: "num" }, money2(state.allowed[x.key]) + " per " + x.unit),
      h("td", { class: "num" }, x.days ? String(state.days[x.key]) : "—")));
    const rx = A.RX.filter((x) => (state.rx[x.key] || 0) > 0).map((x) => h("tr", null,
      h("th", { scope: "row" }, x.label),
      persons ? persons.map((pp) => h("td", { class: "num" }, String(pp.rx[x.key] || 0))) : null,
      h("td", { class: "num" }, String(state.rx[x.key])),
      h("td", { class: "num" }, money2(state.rxCost[x.key]) + " per fill")));
    return [
      h("h2", null, "Your scenario"), facts,
      svc.length ? reportTable("Health care use for the year", [["Service"], ...personHead, [persons ? "Household" : "Count", true], ["Assumed allowed charge", true], ["Days", true]], svc)
        : h("p", null, "No health care visits or services entered."),
      rx.length ? reportTable("Prescription fills for the year", [["Drug category"], ...personHead, [persons ? "Household" : "Fills", true], ["Assumed cost", true]], rx)
        : h("p", null, "No prescription fills entered."),
    ];
  }

  function reportSummary(list) {
    const body = list.map((r) => {
      const res = r.result;
      return h("tr", { class: "grp-" + res.group },
        h("td", { class: "num" }, r.rank === null ? "—" : String(r.rank)),
        h("th", { scope: "row" }, r.plan.carrierName + " — " + r.plan.optionName,
          h("span", { class: "sub" }, ["Code " + res.premium.enrollmentCode, r.plan.networkType, r.plan.optionType, r.availability.status === "maybe" ? "may be available" : null].filter(Boolean).join(" · "))),
        h("td", { class: "num" }, money(res.premium.annual)),
        h("td", { class: "num" }, money(res.medical + res.rx)),
        h("td", { class: "num" }, res.hsaCredit ? "−" + money(res.hsaCredit) : res.hraCredit ? "−" + money(res.hraCredit) : "—"),
        h("td", { class: "num strong" }, r.rank === null ? money(res.total) + "+" : money(res.total)),
        h("td", { class: "num" }, money(r.rangeLow) + " – " + money(r.rangeHigh)),
        h("td", { class: "num" }, res.worstCase === null ? "Not bounded" : money(res.worstCase)),
        h("td", null, GROUP_LABELS[res.group]));
    });
    const sortCol = COLUMNS.find((c) => c.key === state.sort.key);
    const f = state.filters;
    const filters = [f.network ? "network type " + f.network : null, f.optionType ? "plan type " + f.optionType : null, f.hideInsufficient ? "plans with insufficient data hidden" : null].filter(Boolean);
    return [
      h("h2", null, "Results"),
      h("p", null, list.length + " of " + rows.length + " plan options shown" + (filters.length ? " (filtered: " + filters.join(", ") + ")" : "") +
        ", sorted by " + (sortCol ? sortCol.label.toLowerCase() : "net estimate") + (state.sort.dir > 0 ? ", ascending" : ", descending") + ". Lower is better."),
      reportTable(null, [["Rank", true], ["Plan"], ["Premium", true], ["Medical + drugs", true], ["Account", true], ["Net estimate", true], ["If charges ±50%", true], ["Worst case", true], ["Confidence"]], body, { cls: "summary" }),
      list.some((r) => r.rank === null) ? h("p", { class: "callout bad" }, "Plans marked “—” are not ranked: the source data has no usable benefit for something in your scenario, so their totals (shown with “+”) leave that cost out.") : null,
    ];
  }

  function reportPlan(r) {
    const p = r.plan, res = r.result;
    const fin = p.benefits.in.financial[state.enrollmentType];
    const fmtField = (f) => (f.status === "amount" ? money2(f.value) : f.status === "na" ? "Not applicable" : f.status === "missing" ? "Not listed" : f.raw);
    const list = (title, items) => items.length ? [h("h4", null, title), h("ul", null, items.map((x) => h("li", null, x)))] : [];
    return h("section", { class: "report-plan" },
      h("h3", null, p.carrierName + " — " + p.optionName),
      h("p", { class: "muted" }, [r.rank === null ? "Not ranked" : "Rank #" + r.rank, "Enrollment code " + res.premium.enrollmentCode, p.brochureNumber ? "Brochure " + p.brochureNumber : null, p.networkType, p.optionType].filter(Boolean).join(" · ")),
      h("dl", { class: "facts" },
        h("dt", null, "Deductible"), h("dd", null, fmtField(fin.deductible)),
        h("dt", null, "Out-of-pocket maximum"), h("dd", null, fmtField(fin.oopMax)),
        h("dt", null, "Prescription out-of-pocket maximum"), h("dd", null, fmtField(fin.rxOopMax) + " (" + fin.rxOopMode + ")"),
        h("dt", null, "Account"), h("dd", null, p.benefits.in.accountType ? p.benefits.in.accountType + ": " + fmtField(fin.accountAmount) : "None"),
        h("dt", null, "Worst case"), h("dd", null, res.worstCase === null ? "Not bounded by available data" : money2(res.worstCase))),
      breakdownTable(r),
      list("Unresolved terms (not included in the total)", res.unresolved),
      list("Low-confidence terms", res.lowConfidence),
      list("Assumptions used", res.assumptions));
  }

  function buildReport() {
    const out = clear($("print-report"));
    const m = DATA.meta;
    const now = new Date();
    out.append(
      h("header", { class: "report-head" },
        h("h1", null, "FEHB " + m.planYear + " plan cost comparison"),
        h("p", { class: "muted" }, "Prepared " + now.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) +
          " · Data built " + m.buildDate + " · Methodology " + m.methodologyVersion + " · Engine " + E.ENGINE_VERSION + " · Assumptions " + A.ASSUMPTIONS_VERSION),
        h("p", { class: "report-note" }, "Estimates of your yearly cost (your share of premiums plus out-of-pocket costs), not quotes. In-network benefits only; provider networks, formularies and Medicare are not checked. The official plan brochure controls.")),
      ...reportScenario());
    if (!state.acknowledged || !state.location.state || !rows.length) {
      out.append(h("p", { class: "callout" }, !state.acknowledged ? "Accept the notice at the top of the page to include results." :
        !state.location.state ? "Choose a state or territory to include results." : "No plans are available for this location and enrollment."));
      return;
    }
    const list = sortedRows();
    out.append(...reportSummary(list).filter(Boolean));
    const sel = list.filter((r) => state.selected.has(r.plan.id));
    const detail = (sel.length ? sel : list.filter((r) => r.rank !== null).slice(0, 3)).slice(0, REPORT_DETAIL_MAX);
    if (sel.length >= 2) {
      const cmp = $("compare").querySelector("table");
      if (cmp) out.append(h("h2", { class: "page-break" }, "Side by side"), cmp.cloneNode(true));
    }
    out.append(h("h2", { class: sel.length >= 2 ? null : "page-break" }, "Plan details"),
      h("p", null, sel.length ? (sel.length > REPORT_DETAIL_MAX ? "The first " + REPORT_DETAIL_MAX + " of the " + sel.length + " plans you selected." : "The plans you selected for comparison.")
        : "The " + detail.length + " lowest-cost ranked plans. Tick plans in the results to choose which ones appear here."),
      ...detail.map(reportPlan));
    out.append(h("section", { class: "report-plan" },
      h("h2", null, "How to read this report"),
      h("ul", null,
        h("li", null, "Net estimate = annual premium + estimated medical and drug costs − plan account credit (HSA deposit, or HRA up to your modeled costs)."),
        h("li", null, "“If charges ±50%” recalculates with every assumed allowed charge halved and increased by half."),
        h("li", null, "Worst case = annual premium + out-of-pocket maximum (plus a separate prescription maximum) − account credit."),
        h("li", null, "Confidence: “Relies on assumptions” means at least one benefit term or rule was interpreted; the plan details list them.")),
      h("p", { class: "muted" }, "Source data: " + m.sources.map((x) => x.file).join(", ") + " (public-use files from the U.S. Office of Personnel Management). This tool is not affiliated with or endorsed by OPM or any carrier.")));
  }

  // ------------------------------------------------------------------ export / import / storage
  function download(name, type, text) {
    try {
      const url = URL.createObjectURL(new Blob([text], { type }));
      const a = h("a", { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      announce("Downloaded " + name);
    } catch (e) {
      alert("Export failed: " + e.message);
    }
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // guard against spreadsheet formula injection
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCsv() {
    const head = ["Carrier", "Option", "Enrollment code", "Network type", "Option type", "Availability", "Annual premium", "Medical", "Drugs", "HSA credit", "HRA credit", "Net estimate", "Range low (-50%)", "Range high (+50%)", "Light year", "Heavy year", "Worst case", "Confidence", "Unresolved terms", "Low-confidence terms"];
    const lines = [head.map(csvCell).join(",")];
    for (const r of sortedRows()) {
      const s = r.result;
      lines.push([r.plan.carrierName, r.plan.optionName, s.premium.enrollmentCode, r.plan.networkType, r.plan.optionType, r.availability.status, s.premium.annual, s.medical, s.rx, s.hsaCredit, s.hraCredit, s.total, r.rangeLow, r.rangeHigh, r.presets.light, r.presets.heavy, s.worstCase === null ? "Not bounded" : s.worstCase, GROUP_LABELS[s.group], s.unresolved.length, s.lowConfidence.length].map(csvCell).join(","));
    }
    download("fehb-" + DATA.meta.planYear + "-comparison.csv", "text/csv", lines.join("\r\n"));
  }

  function exportJson() {
    const out = {
      generatedBy: "FEHB cost comparator", data: DATA.meta, engineVersion: E.ENGINE_VERSION, assumptionsVersion: A.ASSUMPTIONS_VERSION,
      scenario: scenario(),
      results: sortedRows().map((r) => ({ planId: r.plan.id, carrier: r.plan.carrierName, option: r.plan.optionName, availability: r.availability, rangeLow: r.rangeLow, rangeHigh: r.rangeHigh, presets: r.presets, result: r.result })),
    };
    download("fehb-" + DATA.meta.planYear + "-scenario-and-results.json", "application/json", JSON.stringify(out, null, 2));
  }

  function importFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) { alert("That file is too large to be a saved scenario."); return; }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        applyScenario(validateScenario(parsed.scenario && !parsed.v ? parsed.scenario : parsed));
        announce("Scenario imported");
      } catch (e) {
        alert("Could not import scenario: " + e.message);
      }
    };
    reader.readAsText(file);
  }

  function storage() {
    try { return window.localStorage; } catch (e) { return null; }
  }
  function saveLocal() {
    const s = storage();
    try {
      if (!s) throw new Error("Browser storage is not available");
      s.setItem(STORAGE_KEY, JSON.stringify(scenario()));
      announce("Scenario saved on this device");
      $("btn-load-local").disabled = false;
    } catch (e) { alert("Could not save: " + e.message); }
  }
  function loadLocal() {
    const s = storage();
    try {
      const raw = s && s.getItem(STORAGE_KEY);
      if (!raw) { alert("No saved scenario on this device."); return; }
      applyScenario(validateScenario(JSON.parse(raw)));
      announce("Saved scenario loaded");
    } catch (e) { alert("Could not load the saved scenario: " + e.message); }
  }
  function clearLocal() {
    const s = storage();
    try { if (s) s.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    $("btn-load-local").disabled = true;
    announce("Locally saved data cleared");
  }

  async function copyLink() {
    const hash = encodeHash();
    history.replaceState(null, "", hash);
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      announce("Link copied. The scenario is stored in the link itself, not on a server.");
    } catch (e) {
      prompt("Copy this link:", url);
    }
  }

  // ------------------------------------------------------------------ init
  function init() {
    $("data-version").textContent = DATA.meta.planYear + " FEHB data · built " + DATA.meta.buildDate + " · validation " + DATA.meta.validation.status +
      " · engine " + E.ENGINE_VERSION + " · assumptions " + A.ASSUMPTIONS_VERSION;
    $("sources").textContent = DATA.meta.sources.map((s) => s.file).join(", ");
    $("assumption-source").textContent = A.ASSUMPTIONS_SOURCE;
    renderSources();

    $("ack").addEventListener("change", (e) => { state.acknowledged = e.target.checked; renderResults(); });
    bindCircumstances();
    document.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => loadPreset(b.getAttribute("data-preset"))));
    $("btn-reset-assumptions").addEventListener("click", resetAssumptions);
    $("in-split").addEventListener("change", (e) => {
      state.split = e.target.checked;
      if (splitActive()) state.persons = distribute(state.use, state.rx, personColumns(), state.splitFill);
      renderUse();
      update();
      announce(state.split ? "Use split by person" : "Use shown as household totals");
    });
    $("in-split-fill").addEventListener("change", (e) => {
      state.splitFill = e.target.value;
      if (splitActive()) state.persons = distribute(state.use, state.rx, personColumns(), state.splitFill);
      renderUse();
      update();
      announce(state.splitFill === "person1" ? "All use moved to Person 1" : "Use spread evenly");
    });
    $("btn-csv").addEventListener("click", exportCsv);
    $("btn-json").addEventListener("click", exportJson);
    $("btn-print").addEventListener("click", () => window.print());
    window.addEventListener("beforeprint", buildReport);
    $("btn-link").addEventListener("click", copyLink);
    $("btn-import").addEventListener("click", () => $("file-import").click());
    $("file-import").addEventListener("change", (e) => { importFile(e.target.files[0]); e.target.value = ""; });
    $("btn-save-local").addEventListener("click", saveLocal);
    $("btn-load-local").addEventListener("click", loadLocal);
    $("btn-clear-local").addEventListener("click", clearLocal);
    $("detail-close").addEventListener("click", () => $("detail").close());
    $("f-network").addEventListener("change", (e) => { state.filters.network = e.target.value; renderResults(); });
    $("f-type").addEventListener("change", (e) => { state.filters.optionType = e.target.value; renderResults(); });
    $("f-insufficient").addEventListener("change", (e) => { state.filters.hideInsufficient = e.target.checked; renderResults(); });
    const nets = Array.from(new Set(DATA.plans.map((p) => p.networkType))).sort();
    nets.forEach((n) => $("f-network").append(option(n, n)));
    Array.from(new Set(DATA.plans.map((p) => p.optionType))).sort().forEach((n) => $("f-type").append(option(n, n)));
    try { $("btn-load-local").disabled = !(storage() && storage().getItem(STORAGE_KEY)); } catch (e) { $("btn-load-local").disabled = true; }

    renderCircumstances();
    renderUse();
    let fromHash = null;
    try { fromHash = location.hash ? decodeHash(location.hash) : null; } catch (e) { fromHash = null; }
    if (fromHash) {
      try { applyScenario(validateScenario(fromHash)); announce("Scenario loaded from link"); }
      catch (e) { alert("The scenario in this link could not be used: " + e.message); loadPreset("typical"); }
    } else {
      loadPreset("typical");
    }
  }

  init();
})();
