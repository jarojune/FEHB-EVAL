#!/usr/bin/env python3
"""Build normalized FEHB data from the public-use workbooks.

Usage:
    python3 pipeline/build_data.py [--year 2027] [--data-dir Data] [--out generated]

Outputs:
    generated/fehb-<year>.json              normalized runtime data
    reports/data-validation-report.json     counts, joins, errors and warnings
    reports/parser-exceptions.csv           benefit terms needing review
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import fnmatch
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from benefit_parser import clean, parse_money_field, parse_rx_tier, parse_term, rx_categories, split_lab_xray  # noqa: E402
import overrides as ovr  # noqa: E402

OVERRIDES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "overrides")

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit("openpyxl is required: pip install openpyxl")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA_VERSION = "1.0.0"
METHODOLOGY_VERSION = "1.7.0"

ENROLLMENT_TYPES = ["Self", "Self Plus One", "Self & Family"]
FREQUENCY_PERIODS = {"Biweekly": 26, "Every Four weeks": 13, "Semi-Monthly": 24, "Monthly": 12}

DIAG_COLUMN = "Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)"

# Service key -> list of (component key, benefits column, share of the service's allowed charge)
SERVICE_COLUMNS = {
    "preventive": [("visit", "Preventive Care", 1.0)],
    "primaryCare": [("visit", "Primary Care Office Visit", 1.0)],
    "specialist": [("visit", "Specialist Office Visit", 1.0)],
    "urgentCare": [("visit", "Urgent Care", 1.0)],
    "emergency": [("visit", "Emergency Care", 1.0)],
    "labs": [("test", "Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)", 1.0)],
    # Same workbook column as labs; split_lab_xray separates the two when the source prices them differently.
    "xray": [("test", "Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)", 1.0)],
    "imaging": [("scan", "Diagnostic Tests or Procedures (e.g., CT scans, MRIs, PET Scans)", 1.0)],
    "physicalTherapy": [("visit", "Physical Therapy", 1.0)],
    "occupationalTherapy": [("visit", "Occupational Therapy", 1.0)],
    "speechTherapy": [("visit", "Speech Therapy", 1.0)],
    "chiropractic": [("visit", "Chiropractic", 1.0)],
    "mentalHealthVisit": [("visit", "Professional Services (Mental Health and Substance Use Disorder)", 1.0)],
    "mentalHealthInpatient": [("facility", "Inpatient Hospital (Mental Health and Substance Use Disorder Services)", 1.0)],
    "outpatientSurgery": [
        ("facility", "Other Outpatient Surgery Costs", 0.7),
        ("surgeon", "Doctor Costs for Outpatient Surgery", 0.3),
    ],
    "inpatientAdmission": [
        ("facility", "Hospital Inpatient Cost Per Admission", 0.8),
        ("surgeon", "Doctor Costs for Inpatient Surgery", 0.2),
    ],
    "maternity": [
        ("facility", "Hospital Stay--Vaginal Birth, Cesarean Birth (Maternity Care)", 0.6),
        (
            "professional",
            "Prenatal Care, Screening for Gestational Diabetes, Delivery, and Postpartum Care (Maternity Care)",
            0.4,
        ),
    ],
    "dme": [("item", "Durable Medical Equipment", 1.0)],
}

# Benefits shown in plan details as coverage information only (not costed).
INFO_COLUMNS = [
    "Applied Behavioral Analysis (ABA)",
    "Acupuncture",
    "Diagnosis and Treatment (Infertility Services)",
    "Fertility Preservation Procedures (e.g., iatrogenic infertility) (Infertility Services)",
    "Artificial Insemination Services (e.g. ICI, IVI, IUI)",
    "Assisted Reproductive Technology (ART) (e.g., IVF, GIFT, ZIFT) (Infertility Services)",
    "Hearing Services",
    "Hearing Aids (external)",
    "Hospice Care",
    "Home Health Services (Skilled Nursing Care)",
    "Outpatient Rehabilitation (Skilled Nursing Care Facility)",
    "Diabetes Education",
    "Nutritional Counseling",
    "Routine Dental Exams and Cleaning for Adults",
    "Routine Dental Exams and Cleaning for Children",
    "Routine Eye Exams",
    "Eyeglasses",
    "Contact Lenses",
    "Reconstructive Surgery",
    "Enhanced Lab Network",
]
INFO_NO_DETAILS = [
    "Chronic Disease Management: Heart Disease",
    "Chronic Disease Management: Obesity",
    "Chronic Disease Management: Hypertension",
    "Chronic Disease Management: Asthma",
]

RX_CATEGORIES = ("preventive", "generic", "preferredBrand", "nonPreferred", "specialty")
RX_OOP_COMBINED = re.compile(r"combined|included in|total sum|count toward|not a separate|only combined", re.I)


# ----------------------------------------------------------------------------
class Report:
    def __init__(self):
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.counts: dict = {}
        self.exceptions: list[dict] = []
        self.overrides: list[dict] = []

    def error(self, msg):
        self.errors.append(msg)

    def warn(self, msg):
        self.warnings.append(msg)


def cell_str(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return clean(v)


def read_sheet(path: str) -> list[dict]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows = ws.iter_rows(values_only=True)
    header = [cell_str(h) for h in next(rows)]
    out = []
    for r in rows:
        if r is None or all(c is None or str(c).strip() == "" for c in r):
            continue
        out.append({header[i]: cell_str(r[i]) if i < len(r) else "" for i in range(len(header)) if header[i]})
    wb.close()
    return out


def require_columns(rows, cols, name, report):
    if not rows:
        report.error(f"{name}: workbook is empty")
        return
    missing = [c for c in cols if c not in rows[0]]
    if missing:
        report.error(f"{name}: missing columns {missing}")


def norm_option(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def plan_id(code: str, option: str) -> str:
    return f"{code.strip().upper()}::{norm_option(option)}"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def find_source(data_dir, pattern, report, name):
    matches = sorted(f for f in os.listdir(data_dir) if fnmatch.fnmatch(f, pattern))
    if not matches:
        report.error(f"No source file for {name} matching {pattern}")
        return None
    if len(matches) > 1:
        report.warn(f"Multiple files match {pattern}; using newest name {matches[-1]}")
    return os.path.join(data_dir, matches[-1])


def to_money(s: str):
    s = s.replace("$", "").replace(",", "").strip()
    if not s:
        return None
    try:
        return round(float(s), 2)
    except ValueError:
        return "invalid"


def pad_fips(raw: str, state: str, report: Report, fips_state: dict):
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return None
    if len(digits) > 5:
        report.warn(f"FIPS '{raw}' longer than 5 digits")
        return None
    fips = digits.zfill(5)
    prefix = fips[:2]
    seen = fips_state.setdefault(state, Counter())
    seen[prefix] += 1
    return fips


# ----------------------------------------------------------------------------
def build(year: int, data_dir: str, out_dir: str, reports_dir: str) -> int:
    report = Report()
    with open(os.path.join(ROOT, "pipeline", "config", f"{year}.json")) as f:
        cfg = json.load(f)

    paths = {k: find_source(data_dir, v["pattern"], report, k) for k, v in cfg["sources"].items()}
    if report.errors:
        return finish(report, reports_dir, None, year)

    benefits = read_sheet(paths["benefits"])
    plan_key = read_sheet(paths["planKey"])
    rates = read_sheet(paths["rates"])
    service = read_sheet(paths["serviceArea"])

    require_columns(plan_key, ["Carrier Name", "Plan Option Name", "Plan Code", "Enrollment Code", "Enrollment Type",
                               "Network Type", "Plan Option Type"], "plan key", report)
    require_columns(rates, ["Plan Code", "Enrollment Code", "Rate Type", "Enrollment Type", "Biweekly/Monthly",
                            "Employee Pays", "Government Pays"], "rates", report)
    require_columns(service, ["Option", "Plan Code", "Nationwide (Y/N)", "State code", "Statewide (Y/N)", "County",
                              "County FIPS", "Countywide (Y/N)", "ZIP code"], "service area", report)
    require_columns(benefits, ["Plan Option Name", "Plan Code", "In-network/out-of-network", "Plan Option Type"]
                    + [c for comps in SERVICE_COLUMNS.values() for _, c, _ in comps], "benefits", report)
    if report.errors:
        return finish(report, reports_dir, None, year)

    exp = cfg["expected"]
    for key, rows in [("planKeyRows", plan_key), ("rateRows", rates), ("serviceAreaRows", service), ("benefitRows", benefits)]:
        report.counts[key] = len(rows)
        if key in exp and exp[key] != len(rows):
            report.warn(f"{key}: expected {exp[key]}, found {len(rows)}")

    # ---- plans from plan key --------------------------------------------------
    plans: dict[str, dict] = {}
    code_to_plan: dict[str, str] = {}
    for r in plan_key:
        pid = plan_id(r["Plan Code"], r["Plan Option Name"])
        p = plans.get(pid)
        if p is None:
            p = plans[pid] = {
                "id": pid,
                "planCode": r["Plan Code"].strip().upper(),
                "optionName": r["Plan Option Name"],
                "carrierName": r["Carrier Name"],
                "planName": r.get("Plan Code Name", ""),
                "brochureNumber": r.get("Brochure Number", ""),
                "brochureName": r.get("Brochure Name", ""),
                "networkType": r["Network Type"],
                "optionType": r["Plan Option Type"],
                "drugListIds": r.get("Drug List IDs", ""),
                "phone": r.get("Phone Number", ""),
                "links": {
                    "carrier": r.get("Carrier URL", ""),
                    "sbc": r.get("SBC URL", ""),
                    "providerDirectory": r.get("Provider Directory URL", ""),
                    "formulary": r.get("Plan Formulary URL", ""),
                },
                "enrollments": {},
            }
        et = r["Enrollment Type"]
        if et not in ENROLLMENT_TYPES:
            report.error(f"Unknown enrollment type '{et}' for {r['Enrollment Code']}")
            continue
        code = r["Enrollment Code"].strip().upper()
        if code in code_to_plan:
            report.error(f"Duplicate enrollment code {code}")
        code_to_plan[code] = pid
        if et in p["enrollments"]:
            report.error(f"{pid}: duplicate enrollment type {et}")
        p["enrollments"][et] = {"code": code, "rates": {}}

    report.counts["planOptions"] = len(plans)
    report.counts["planCodes"] = len({p["planCode"] for p in plans.values()})
    if len(plans) != exp.get("planOptions", len(plans)):
        report.warn(f"planOptions: expected {exp['planOptions']}, found {len(plans)}")
    for p in plans.values():
        if len(p["enrollments"]) != 3:
            report.error(f"{p['id']}: has {len(p['enrollments'])} enrollment types, expected 3")

    # ---- rates -------------------------------------------------------------------
    rate_categories: list[str] = []
    freqs_by_cat: dict[str, set] = defaultdict(set)
    seen_rate_keys = set()
    for r in rates:
        suffix = r["Enrollment Code"].strip().upper()
        pc = r["Plan Code"].strip().upper()
        if not re.fullmatch(r"[1-6]", suffix):
            report.error(f"Rate enrollment suffix '{suffix}' for plan {pc} is not a single digit 1-6")
            continue
        full = pc + suffix
        pid = code_to_plan.get(full)
        if pid is None:
            report.error(f"Rate for {full} has no plan-key enrollment record")
            continue
        p = plans[pid]
        et = r["Enrollment Type"]
        enr = p["enrollments"].get(et)
        if enr is None or enr["code"] != full:
            report.error(f"Rate {full} enrollment type '{et}' does not match plan key")
            continue
        cat = r["Rate Type"]
        freq = r["Biweekly/Monthly"]
        if freq not in FREQUENCY_PERIODS:
            report.error(f"Unknown premium frequency '{freq}'")
            continue
        key = (full, cat, freq)
        if key in seen_rate_keys:
            report.error(f"Duplicate rate {key}")
            continue
        seen_rate_keys.add(key)
        emp = to_money(r["Employee Pays"])
        gov = to_money(r["Government Pays"])
        if emp in (None, "invalid"):
            report.error(f"Invalid employee premium for {key}: '{r['Employee Pays']}'")
            continue
        if gov == "invalid":
            report.warn(f"Invalid government share for {key}; treated as 0")
            gov = None
        if cat not in rate_categories:
            rate_categories.append(cat)
        freqs_by_cat[cat].add(freq)
        enr["rates"].setdefault(cat, {})[freq] = emp
    for p in plans.values():
        for et, enr in p["enrollments"].items():
            if not enr["rates"]:
                report.error(f"{enr['code']}: no rates")
    order = ["NP Active", "Annuitant", "FDIC", "Former Spouse Enrollee", "Temporary Continuation of Coverage (TCC)"]
    rate_categories.sort(key=lambda c: order.index(c) if c in order else 99)

    # ---- benefits ----------------------------------------------------------------
    exception_rows = report.exceptions
    tier_labels = Counter()
    ovr_entries, ovr_errors = ovr.load(OVERRIDES_DIR, year)
    for e in ovr_errors:
        report.error(e)
    ovr_index = ovr.index(ovr_entries) if not ovr_errors else {}
    ovr_used = set()
    amt_entries, amt_errors = ovr.load_amounts(OVERRIDES_DIR, year)
    for e in amt_errors:
        report.error(e)
    amt_index = {} if amt_errors else {(o["planId"], o["network"], o["enrollmentType"], o["field"]): o for o in amt_entries}
    amt_used = set()
    rxm_entries, rxm_errors = ovr.load_rx_oop_modes(OVERRIDES_DIR, year)
    for e in rxm_errors:
        report.error(e)
    rxm_index = {} if rxm_errors else {(o["planId"], o["network"]): o for o in rxm_entries}
    rxm_used = set()

    def corrected_amount(pid, side, et, field, fld):
        """Apply a reviewed brochure correction to a deductible, OOP maximum or account amount."""
        o = amt_index.get((pid, side, et, field))
        if o is None:
            return fld
        amt_used.add((pid, side, et, field))
        errs: list[str] = []
        out = ovr.apply_amount(fld, o, errs)
        for e in errs:
            report.error(e)
        if not errs:
            report.overrides.append({"planId": pid, "network": side, "field": f"{field} ({et})", "raw": fld["raw"],
                                     "details": "", "citation": out["override"]["citation"], "reviewed": o["reviewed"],
                                     "reviewer": o.get("reviewer", ""), "note": o["note"]})
        return out

    def corrected(pid, side, field, term, service=None):
        """Apply a reviewed override to a term, if there is one. An override naming a service wins."""
        key = (pid, side, field, service)
        if key not in ovr_index:
            key = (pid, side, field, None)
        o = ovr_index.get(key)
        if o is None:
            return term
        ovr_used.add(key)
        errs: list[str] = []
        out = ovr.apply(term, o, errs)
        for e in errs:
            report.error(e)
        if not errs:
            report.overrides.append({"planId": pid, "network": side,
                                     "field": field + (f" [{o['service']}]" if o.get("service") else ""), "raw": term["raw"],
                                     "details": term.get("details", ""), "citation": out["override"]["citation"],
                                     "reviewed": o["reviewed"], "reviewer": o.get("reviewer", ""), "note": o["note"]})
        return out

    for r in benefits:
        pid = plan_id(r["Plan Code"], r["Plan Option Name"])
        p = plans.get(pid)
        if p is None:
            report.error(f"Benefits record {pid} has no plan-key record")
            continue
        net = r["In-network/out-of-network"].strip().lower()
        side = "in" if net.startswith("in") else "out" if net.startswith("out") else None
        if side is None:
            report.error(f"{pid}: unknown network value '{r['In-network/out-of-network']}'")
            continue
        bucket = p.setdefault("benefits", {})
        if side in bucket:
            report.error(f"{pid}: duplicate {side}-network benefits record")
        b = bucket[side] = {"financial": {}, "services": {}, "rx": {}, "info": {}}

        # Financials by enrollment type
        rx_suffix = {"Self": "Self", "Self Plus One": "Self Plus One", "Self & Family": "Self and Family"}
        for et in ENROLLMENT_TYPES:
            ded = corrected_amount(pid, side, et, "deductible", parse_money_field(r.get(f"Annual deductible ({et})")))
            oop = corrected_amount(pid, side, et, "oopMax", parse_money_field(r.get(f"Annual out-of-pocket maximum ({et})")))
            rxo = corrected_amount(pid, side, et, "rxOopMax",
                                   parse_money_field(r.get(f"Annual Out-of-Pocket Maximum for Prescription ({rx_suffix[et]})")))
            rxd = clean(r.get(f"Annual Out-of-Pocket Maximum for Prescription ({rx_suffix[et]}) Additional Details"))
            acct_amt = corrected_amount(pid, side, et, "accountAmount",
                                        parse_money_field(r.get(f"Medical account contribution ({et})")))
            net_ded = parse_money_field(r.get(f"Net deductible ({et})"))
            rx_mode, rx_conf = "combined", "high"
            if rxo["status"] == "amount":
                if oop["status"] == "amount" and rxo["value"] == oop["value"]:
                    rx_mode = "combined"
                elif RX_OOP_COMBINED.search(rxd):
                    rx_mode = "combined"
                    rx_conf = "low"
                else:
                    rx_mode = "separate"
                    rx_conf = "low"
            elif rxo["status"] == "unparsed":
                rx_conf = "low"
            rxm = rxm_index.get((pid, side))
            if rxm is not None:
                rx_mode, rx_conf = rxm["mode"], "high"
                rxm_used.add((pid, side))
            fin = {
                "deductible": ded,
                "oopMax": oop,
                "rxOopMax": rxo,
                "rxOopDetails": rxd,
                "rxOopMode": rx_mode,
                "rxOopConfidence": rx_conf,
                "accountAmount": acct_amt,
                "netDeductible": net_ded,
            }
            if rxm is not None:
                fin["rxOopRule"] = ovr.rx_oop_rule(rxm)
            b["financial"][et] = fin
            for label, fld in (("deductible", ded), ("out-of-pocket maximum", oop), ("account contribution", acct_amt)):
                if fld["status"] == "unparsed":
                    exception_rows.append({"planId": pid, "network": side, "field": f"{label} ({et})", "raw": fld["raw"],
                                           "details": "", "confidence": "unresolved", "notes": "Unparsed amount"})
            if side == "in" and rx_conf == "low":
                exception_rows.append({"planId": pid, "network": side, "field": f"Rx OOP max ({et})", "raw": rxo["raw"],
                                       "details": rxd, "confidence": "low",
                                       "notes": f"Rx OOP relationship to medical OOP inferred as '{rx_mode}'"})
        acct_type = clean(r.get("Type of account"))
        b["accountType"] = "" if acct_type.lower() in ("", "not applicable") else acct_type

        # Services
        split = split_lab_xray(r.get(DIAG_COLUMN), r.get(DIAG_COLUMN + " Additional Details"))
        for skey, comps in SERVICE_COLUMNS.items():
            for ckey, col, _share in comps:
                if col == DIAG_COLUMN:
                    parsed = split[skey] if split else parse_term(r.get(col), r.get(col + " Additional Details"))
                    term = corrected(pid, side, col, parsed, skey)
                    # Without a split or a service-specific correction, labs and X-rays share one term:
                    # report it once.
                    if skey == "xray" and term == b["services"]["labs"]["test"]:
                        b["services"].setdefault(skey, {})[ckey] = term
                        continue
                else:
                    term = corrected(pid, side, col, parse_term(r.get(col), r.get(col + " Additional Details")))
                b["services"].setdefault(skey, {})[ckey] = term
                if term["confidence"] in ("low", "unresolved"):
                    exception_rows.append({"planId": pid, "network": side,
                                           "field": col + (f" [{skey}]" if col == DIAG_COLUMN and split else ""),
                                           "raw": term["raw"],
                                           "details": term["details"], "confidence": term["confidence"],
                                           "notes": " | ".join(term["notes"])})
        finalize_visit_rules(b["services"])
        # Rx
        tiers = [parse_rx_tier(r.get(f"Tier {i}")) for i in range(7)]
        for t in tiers:
            if t:
                tier_labels[t["label"]] += 1
        cats, unmapped = rx_categories(tiers)
        for lbl in unmapped:
            report.error(f"{pid} ({side}): drug tier label '{lbl}' has no category mapping")
        # A reviewed override can supply a drug category the workbook lists no tier for; its
        # expected source text is then empty.
        for cat in RX_CATEGORIES:
            if cat not in cats and (pid, side, f"Rx {cat}", None) in ovr_index:
                cats[cat] = {"tier": None, "label": "Not listed in workbook", "term": parse_term("")}
        for cat, entry in cats.items():
            entry["term"] = corrected(pid, side, f"Rx {cat}", entry["term"])
        b["rx"] = cats
        b["rxTiers"] = [t["raw"] if t else "" for t in tiers]
        b["mailOrder"] = clean(r.get("Mail Order Pharmacy"))
        for cat, entry in cats.items():
            if entry["term"]["confidence"] in ("low", "unresolved") and side == "in":
                exception_rows.append({"planId": pid, "network": side, "field": f"Rx {cat}", "raw": entry["term"]["raw"],
                                       "details": "", "confidence": entry["term"]["confidence"],
                                       "notes": " | ".join(entry["term"]["notes"])})

        # Information-only benefits
        for col in INFO_COLUMNS:
            v = clean(r.get(col))
            d = clean(r.get(col + " Additional Details"))
            if v or d:
                b["info"][col] = [v, d]
        for col in INFO_NO_DETAILS:
            v = clean(r.get(col))
            if v:
                b["info"][col] = [v, ""]

    report.counts["rxTierLabels"] = dict(tier_labels)
    for key in set(ovr_index) - ovr_used:
        report.error(f"Override for {key[0]} {key[1]} '{key[2]}'" + (f" [{key[3]}]" if key[3] else "")
                     + " matches no benefit term (check the plan ID and field name)")
    for key in set(rxm_index) - rxm_used:
        report.error(f"Rx OOP mode for {key[0]} {key[1]} matches no plan (check the plan ID)")
    for o in rxm_entries if not rxm_errors else []:
        if (o["planId"], o["network"]) in rxm_used:
            report.overrides.append({"planId": o["planId"], "network": o["network"], "field": "Rx OOP max (all enrollment types)",
                                     "raw": "", "details": "", "citation": ovr.rx_oop_rule(o)["citation"],
                                     "reviewed": o["reviewed"], "reviewer": o.get("reviewer", ""),
                                     "note": o["mode"] + ": " + o["note"]})
    report.counts["rxOopModeRules"] = len(rxm_used)
    for key in set(amt_index) - amt_used:
        report.error(f"Amount correction for {key[0]} {key[1]} {key[2]} '{key[3]}' matches no plan (check the plan ID)")
    report.counts["overridesApplied"] = len(report.overrides)
    for p in plans.values():
        bb = p.get("benefits", {})
        if "in" not in bb or "out" not in bb:
            report.error(f"{p['id']}: missing in- or out-of-network benefits record")

    # Family limits: how a family deductible or out-of-pocket maximum applies to each person. Plans
    # without an entry use the default (embedded at the Self Only amount); see methodology §3.2.
    fam_entries, fam_errors = ovr.load_family(OVERRIDES_DIR, year)
    for e in fam_errors:
        report.error(e)
    for o in fam_entries if not fam_errors else []:
        p = plans.get(o["planId"])
        if p is None:
            report.error(f"Family limit for {o['planId']} names a plan that does not exist")
            continue
        for side in (("in", "out") if o["network"] == "both" else (o["network"],)):
            b = p.get("benefits", {}).get(side)
            if b is None:
                continue
            b.setdefault("familyLimits", {})[o["limit"]] = ovr.family_rule(o)
            report.overrides.append({"planId": o["planId"], "network": side, "field": f"Family {o['limit']} rule",
                                     "raw": "", "details": "", "citation": ovr.family_rule(o)["citation"],
                                     "reviewed": o["reviewed"], "reviewer": o.get("reviewer", ""),
                                     "note": o["mode"] + ": " + o["note"]})
    report.counts["familyLimitRules"] = len(fam_entries) if not fam_errors else 0

    # Data-quality checks on account contributions
    for p in plans.values():
        b = p.get("benefits", {}).get("in")
        if not b:
            continue
        for et in ENROLLMENT_TYPES:
            a = b["financial"][et]["accountAmount"]
            if b["accountType"] and a["status"] == "amount" and a["value"] < 200:
                report.warn(f"{p['id']} {et}: account contribution ${a['value']:.2f} is unusually low; verify against brochure")
                b["financial"][et]["accountFlag"] = (
                    "Contribution is unusually low compared with other plans. The source's net deductible treats it as an "
                    "annual amount; verify against the plan brochure."
                )

    # ---- service area ------------------------------------------------------------
    counties_by_state: dict[str, dict] = defaultdict(dict)
    fips_state: dict[str, Counter] = {}
    padded = 0
    zip_rows = 0
    for r in service:
        pid = plan_id(r["Plan Code"], r["Option"])
        p = plans.get(pid)
        if p is None:
            report.error(f"Service-area record {pid} has no plan-key record")
            continue
        sa = p.setdefault("serviceArea", {"nationwide": False, "states": [], "counties": [], "partial": {}, "records": 0})
        sa["records"] += 1
        nat = r["Nationwide (Y/N)"].upper() == "Y"
        st = r["State code"].upper()
        statewide = r["Statewide (Y/N)"].upper() == "Y"
        cw = r["Countywide (Y/N)"].upper()
        if nat:
            sa["nationwide"] = True
            continue
        if not st:
            report.error(f"{pid}: service-area record missing state")
            continue
        if statewide:
            if st not in sa["states"]:
                sa["states"].append(st)
            continue
        raw_fips = r["County FIPS"]
        if raw_fips and len(re.sub(r"\D", "", raw_fips)) < 5:
            padded += 1
        fips = pad_fips(raw_fips, st, report, fips_state)
        if not fips:
            report.error(f"{pid}: county record in {st} without FIPS")
            continue
        counties_by_state[st][fips] = r["County"].title()
        if cw == "Y":
            if fips not in sa["counties"]:
                sa["counties"].append(fips)
        elif cw == "N":
            zips = [z.strip().zfill(5) for z in re.split(r"[,\s;]+", r["ZIP code"]) if z.strip()]
            bad = [z for z in zips if not re.fullmatch(r"\d{5}", z)]
            if bad:
                report.warn(f"{pid}: invalid ZIP values {bad[:5]}")
            zips = [z for z in zips if re.fullmatch(r"\d{5}", z)]
            if not zips:
                report.error(f"{pid}: partial county {fips} has no ZIP codes")
            zip_rows += 1
            existing = sa["partial"].setdefault(fips, [])
            existing.extend(z for z in zips if z not in existing)
        else:
            report.error(f"{pid}: county record {fips} has blank Countywide flag")

    # A state's FIPS prefix should be consistent.
    for st, ctr in fips_state.items():
        if len(ctr) > 1:
            report.warn(f"State {st} has counties with multiple FIPS state prefixes: {dict(ctr)}")
    report.counts["fipsZeroPadded"] = padded
    report.counts["partialCountyRows"] = zip_rows
    conflicts = 0
    for p in plans.values():
        sa = p.get("serviceArea")
        if not sa:
            continue
        for fips in list(sa["partial"]):
            if fips in sa["counties"]:
                conflicts += 1
                report.warn(f"{p['id']}: county {fips} listed as both countywide and partial; countywide takes precedence")
                del sa["partial"][fips]
    report.counts["countyConflicts"] = conflicts
    for p in plans.values():
        if "serviceArea" not in p:
            report.error(f"{p['id']}: no service-area records")

    states = sorted({st for p in plans.values() for st in p.get("serviceArea", {}).get("states", [])}
                    | set(counties_by_state.keys()))

    # ---- metadata & output ---------------------------------------------------------
    plan_list = sorted(plans.values(), key=lambda p: (p["carrierName"].lower(), p["optionName"].lower()))
    meta = {
        "planYear": year,
        "schemaVersion": SCHEMA_VERSION,
        "methodologyVersion": METHODOLOGY_VERSION,
        "buildDate": build_date(),
        "sources": [
            {"role": k, "file": os.path.basename(v), "sha256": sha256(v)} for k, v in paths.items()
        ],
        "validation": {"status": "pass" if not report.errors else "fail", "errors": len(report.errors),
                       "warnings": len(report.warnings)},
    }
    data = {
        "meta": meta,
        "enrollmentTypes": ENROLLMENT_TYPES,
        "rateCategories": rate_categories,
        "frequencies": {c: [f for f in FREQUENCY_PERIODS if f in freqs_by_cat[c]] for c in rate_categories},
        "periodsPerYear": FREQUENCY_PERIODS,
        "states": {st: {"counties": dict(sorted(counties_by_state.get(st, {}).items(), key=lambda kv: kv[1]))}
                   for st in states},
        "plans": plan_list,
    }
    return finish(report, reports_dir, data, year, out_dir)


TERM_DEFAULTS = {"amount": None, "rate": None, "perDay": False, "capPerAdmission": None, "minPerUnit": None,
                 "maxPerUnit": None, "deductible": "unspecified", "balanceBilling": False, "confidence": "high",
                 "notes": [], "details": "", "override": None, "limit": None, "after": None, "plusCopay": None,
                 "sepDeductible": None}

THERAPIES = ("physicalTherapy", "occupationalTherapy", "speechTherapy")
OFFICE_VISITS = ("primaryCare", "specialist", "urgentCare", "mentalHealthVisit")


def finalize_visit_rules(services: dict) -> None:
    """Turn parsed visit limits and thresholds into engine form, deciding which services share a count.

    - A therapy limit described as combined is shared by the therapies it names (all three if it names none).
    - A visit threshold ("first 5 free", "11th and subsequent visits") worded identically for two or more
      office-visit services is shared by them, as the brochures for those plans describe.
    - Preventive care keeps its own cost share; a threshold listed for it is ignored.
    """
    for skey, comps in services.items():
        for t in comps.values():
            lim = t.get("limit")
            if lim and "mentions" in lim:
                group = None
                if skey in THERAPIES and lim["combined"]:
                    members = set(lim["mentions"]) | {skey} if lim["mentions"] else set(THERAPIES)
                    if len(members) > 1:
                        group = "+".join(sorted(members))
                t["limit"] = {"units": lim["units"], "group": group}
            if skey == "preventive" and t.get("after"):
                t["after"] = None
                t["notes"].append("A visit threshold is listed, but preventive care is modeled at its stated cost share")
    shared: dict[str, list] = {}
    for skey in OFFICE_VISITS:
        for t in services.get(skey, {}).values():
            if t.get("after"):
                shared.setdefault(json.dumps(t["after"], sort_keys=True) + "|" + t["details"].lower(), []).append(t)
    for i, (_k, terms) in enumerate(sorted(shared.items())):
        group = f"office{i + 1}" if len(terms) > 1 else None
        for t in terms:
            t["after"] = {**t["after"], "group": group}


def compact(o, table: list, index: dict):
    """Shrink the embedded data.

    Benefit terms drop default-valued fields and are interned into ``table``; plans then
    reference a term by its integer index. The runtime engine restores the defaults
    (see TERM_DEFAULTS in src/engine.js) and resolves indexes.
    """
    if isinstance(o, dict):
        is_term = "raw" in o and "type" in o
        out = {}
        for k, v in o.items():
            if is_term and k in TERM_DEFAULTS and v == TERM_DEFAULTS[k]:
                continue
            out[k] = compact(v, table, index)
        if is_term:
            key = json.dumps(out, sort_keys=True)
            if key not in index:
                index[key] = len(table)
                table.append(out)
            return index[key]
        return out
    if isinstance(o, list):
        return [compact(v, table, index) for v in o]
    return o


def build_date() -> str:
    """Build date stamped into the data.

    ``FEHB_BUILD_DATE=YYYY-MM-DD`` overrides today's date so a rebuild can be byte-for-byte
    reproducible; CI uses this to check that committed build outputs are up to date.
    """
    override = os.environ.get("FEHB_BUILD_DATE", "").strip()
    if override:
        try:
            return dt.date.fromisoformat(override).isoformat()
        except ValueError:
            sys.exit(f"FEHB_BUILD_DATE must be YYYY-MM-DD, got '{override}'")
    return dt.date.today().isoformat()


def finish(report: Report, reports_dir: str, data, year, out_dir=None) -> int:
    os.makedirs(reports_dir, exist_ok=True)
    rep = {
        "planYear": year,
        "status": "pass" if not report.errors else "fail",
        "counts": report.counts,
        "errors": report.errors,
        "warnings": report.warnings,
        "parserExceptionCount": len(report.exceptions),
        "parserExceptionsByConfidence": dict(Counter(e["confidence"] for e in report.exceptions)),
        "overridesApplied": report.counts.get("overridesApplied", 0),
        "familyLimitRules": report.counts.get("familyLimitRules", 0),
        "rxOopModeRules": report.counts.get("rxOopModeRules", 0),
    }
    with open(os.path.join(reports_dir, "data-validation-report.json"), "w") as f:
        json.dump(rep, f, indent=2)
    with open(os.path.join(reports_dir, "parser-exceptions.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["planId", "network", "field", "raw", "details", "confidence", "notes"])
        w.writeheader()
        for e in report.exceptions:
            w.writerow(e)
    with open(os.path.join(reports_dir, "overrides-applied.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["planId", "network", "field", "raw", "details", "citation", "reviewed", "reviewer", "note"])
        w.writeheader()
        for e in report.overrides:
            w.writerow(e)
    if data is not None and out_dir:
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, f"fehb-{year}.json"), "w") as f:
            table: list = []
            plans = compact(data["plans"], table, {})
            json.dump({**data, "terms": table, "plans": plans}, f, separators=(",", ":"), ensure_ascii=False)
    print(f"Validation: {rep['status']}  errors={len(report.errors)}  warnings={len(report.warnings)}  "
          f"parser exceptions={len(report.exceptions)}  overrides applied={rep['overridesApplied']}  "
          f"family limit rules={rep['familyLimitRules']}  Rx OOP mode rules={rep['rxOopModeRules']}")
    for e in report.errors[:20]:
        print("  ERROR:", e)
    return 0 if not report.errors else 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", type=int, default=2027)
    ap.add_argument("--data-dir", default=os.path.join(ROOT, "Data"))
    ap.add_argument("--out", default=os.path.join(ROOT, "generated"))
    ap.add_argument("--reports", default=os.path.join(ROOT, "reports"))
    a = ap.parse_args()
    sys.exit(build(a.year, a.data_dir, a.out, a.reports))


if __name__ == "__main__":
    main()
