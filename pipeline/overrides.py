"""Manual corrections to parsed benefit terms, with a citation for each.

Overrides live in ``pipeline/overrides/<year>.json``. Each entry names one benefit term by
plan ID, network side and field, repeats the source text it was written against, and gives
the corrected term plus the brochure page that supports it. See docs/overrides.md.

The build fails if an override is malformed, names a plan or field that does not exist,
or no longer matches the source text (for example after OPM republishes a workbook). A
stale correction is never applied silently.
"""
from __future__ import annotations

import json
import os
import re

from benefit_parser import clean

# Fields an override may set on a term, with their validators.
TERM_TYPES = {"copay", "coinsurance", "nothing", "all", "not_applicable"}
DEDUCTIBLE = {"applies", "waived", "unspecified"}


def _num(v, lo=0.0, hi=None):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v >= lo and (hi is None or v <= hi)


def _int(v, lo=1):
    return isinstance(v, int) and not isinstance(v, bool) and v >= lo


def _group(v):
    return v is None or (isinstance(v, str) and v.strip() != "")


def _after_term(v):
    return (isinstance(v, dict) and v.get("type") in ("copay", "coinsurance", "nothing")
            and set(v) <= {"type", "amount", "rate", "deductible"}
            and (v["type"] != "copay" or _num(v.get("amount")))
            and (v["type"] != "coinsurance" or _num(v.get("rate"), 0, 1))
            and v.get("deductible", "unspecified") in DEDUCTIBLE)


TERM_FIELDS = {
    "type": lambda v: v in TERM_TYPES,
    "amount": lambda v: v is None or _num(v),
    "rate": lambda v: v is None or _num(v, 0, 1),
    "perDay": lambda v: isinstance(v, bool),
    "capPerAdmission": lambda v: v is None or _num(v),
    "minPerUnit": lambda v: v is None or _num(v),
    "maxPerUnit": lambda v: v is None or _num(v),
    "deductible": lambda v: v in DEDUCTIBLE,
    # Visit limit: units beyond `units` per person are not covered; `group` shares the count across services.
    "limit": lambda v: v is None or (isinstance(v, dict) and set(v) <= {"units", "group"} and _int(v.get("units"))
                                     and _group(v.get("group"))),
    # Threshold: after the first `units` per person, `term` applies instead.
    "after": lambda v: v is None or (isinstance(v, dict) and set(v) <= {"units", "term", "group"} and _int(v.get("units"), 0)
                                     and _after_term(v.get("term")) and _group(v.get("group"))),
    "plusCopay": lambda v: v is None or (isinstance(v, dict) and set(v) <= {"amount", "perDay", "capPerAdmission"}
                                         and _num(v.get("amount")) and isinstance(v.get("perDay", False), bool)
                                         and (v.get("capPerAdmission") is None or _num(v.get("capPerAdmission")))),
    "sepDeductible": lambda v: v is None or (isinstance(v, dict) and set(v) == {"amount", "key"} and _num(v["amount"])
                                             and isinstance(v["key"], str) and v["key"]),
}
# Fields that feed more than one estimate service. An override may name one of them in "service";
# without it, the override applies to all of them.
SERVICES_BY_FIELD = {"Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)": ("labs", "xray")}
REQUIRED = ("planId", "network", "field", "expect", "term", "citation", "reviewed", "note")
FIELD_RX = re.compile(r"^Rx (preventive|generic|preferredBrand|nonPreferred|specialty)$")
DATE_RX = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def load(overrides_dir: str, year: int) -> tuple[list[dict], list[str]]:
    """Read and validate the override file. Returns (overrides, errors). A missing file means no overrides."""
    path = os.path.join(overrides_dir, f"{year}.json")
    if not os.path.exists(path):
        return [], []
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    errors = []
    if doc.get("planYear") != year:
        errors.append(f"{path}: planYear must be {year}")
    entries = doc.get("overrides", [])
    seen = set()
    for i, o in enumerate(entries):
        where = f"override #{i + 1} ({o.get('planId')}, {o.get('network')}, {o.get('field')}" + (f" [{o['service']}]" if o.get("service") else "") + ")"
        missing = [k for k in REQUIRED if k not in o]
        if missing:
            errors.append(f"{where}: missing {', '.join(missing)}")
            continue
        if o["network"] not in ("in", "out"):
            errors.append(f"{where}: network must be 'in' or 'out'")
        if "service" in o and o["service"] not in SERVICES_BY_FIELD.get(o["field"], ()):
            errors.append(f"{where}: service must be one of {', '.join(SERVICES_BY_FIELD.get(o['field'], ())) or '(none: this field feeds one service)'}")
        key = (o["planId"], o["network"], o["field"], o.get("service"))
        if key in seen:
            errors.append(f"{where}: duplicate override for this term")
        seen.add(key)
        exp = o["expect"]
        if not isinstance(exp, dict) or "raw" not in exp:
            errors.append(f"{where}: expect must give the source 'raw' text (and 'details' if any)")
        t = o["term"]
        if not isinstance(t, dict) or "type" not in t:
            errors.append(f"{where}: term must give at least 'type'")
            continue
        for k, v in t.items():
            check = TERM_FIELDS.get(k)
            if check is None:
                errors.append(f"{where}: term field '{k}' cannot be overridden")
            elif not check(v):
                errors.append(f"{where}: invalid term {k}={v!r}")
        if t["type"] == "copay" and not _num(t.get("amount")):
            errors.append(f"{where}: a copay needs an amount")
        if t["type"] == "coinsurance" and not _num(t.get("rate"), 0, 1):
            errors.append(f"{where}: coinsurance needs a rate between 0 and 1")
        c = o["citation"]
        if not isinstance(c, dict) or not c.get("document") or not c.get("page"):
            errors.append(f"{where}: citation needs a document and page")
        if not DATE_RX.match(str(o["reviewed"])):
            errors.append(f"{where}: reviewed must be a YYYY-MM-DD date")
        if "reviewer" in o and not str(o["reviewer"]).strip():
            errors.append(f"{where}: reviewer, if given, must not be empty")
        if not str(o["note"]).strip():
            errors.append(f"{where}: note must explain the correction")
    return entries, errors


# ---- prescription out-of-pocket maximum: combined or separate -----------------------------
# Whether a plan's prescription out-of-pocket maximum is part of its medical one (combined) or a
# second, separate limit. The build infers this from the workbook; an entry records the brochure.
RX_OOP_MODES = ("combined", "separate")
RX_OOP_REQUIRED = ("planId", "network", "mode", "citation", "reviewed", "note")


def load_rx_oop_modes(overrides_dir: str, year: int) -> tuple[list[dict], list[str]]:
    """Read and validate ``rxOopModes`` from the override file. Returns (entries, errors)."""
    path = os.path.join(overrides_dir, f"{year}.json")
    if not os.path.exists(path):
        return [], []
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    errors = []
    seen = set()
    entries = doc.get("rxOopModes", [])
    for i, o in enumerate(entries):
        where = f"Rx OOP mode #{i + 1} ({o.get('planId')}, {o.get('network')})"
        missing = [k for k in RX_OOP_REQUIRED if k not in o]
        if missing:
            errors.append(f"{where}: missing {', '.join(missing)}")
            continue
        extra = set(o) - set(RX_OOP_REQUIRED) - {"reviewer"}
        if extra:
            errors.append(f"{where}: unexpected keys {', '.join(sorted(extra))}")
        if o["network"] not in ("in", "out"):
            errors.append(f"{where}: network must be 'in' or 'out'")
        if o["mode"] not in RX_OOP_MODES:
            errors.append(f"{where}: mode must be 'combined' or 'separate'")
        key = (o["planId"], o["network"])
        if key in seen:
            errors.append(f"{where}: duplicate entry for this plan and network")
        seen.add(key)
        c = o["citation"]
        if not isinstance(c, dict) or not c.get("document") or not c.get("page"):
            errors.append(f"{where}: citation needs a document and page")
        if not DATE_RX.match(str(o["reviewed"])):
            errors.append(f"{where}: reviewed must be a YYYY-MM-DD date")
        if "reviewer" in o and not str(o["reviewer"]).strip():
            errors.append(f"{where}: reviewer, if given, must not be empty")
        if not str(o["note"]).strip():
            errors.append(f"{where}: note must explain the rule")
    return entries, errors


def rx_oop_rule(o: dict) -> dict:
    """The compact rule stored with each enrollment type's financials."""
    c = o["citation"]
    return {"note": o["note"], "citation": c["document"] + ", page " + str(c["page"]),
            "url": c.get("url", ""), "reviewed": o["reviewed"]}


# ---- family limits -------------------------------------------------------------------
# How a Self Plus One or Self and Family deductible or out-of-pocket maximum applies to each person.
# The default (no entry) is "embedded": no one person pays more than the Self Only amount, and the
# household stops at the family amount. An entry records a brochure that says otherwise.
FAMILY_LIMITS = ("deductible", "oopMax", "rxOopMax")
FAMILY_MODES = ("embedded", "aggregate")
FAMILY_REQUIRED = ("planId", "network", "limit", "mode", "citation", "reviewed", "note")


def load_family(overrides_dir: str, year: int) -> tuple[list[dict], list[str]]:
    """Read and validate ``familyLimits`` from the override file. Returns (entries, errors)."""
    path = os.path.join(overrides_dir, f"{year}.json")
    if not os.path.exists(path):
        return [], []
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    errors = []
    seen = set()
    entries = doc.get("familyLimits", [])
    for i, o in enumerate(entries):
        where = f"family limit #{i + 1} ({o.get('planId')}, {o.get('network')}, {o.get('limit')})"
        missing = [k for k in FAMILY_REQUIRED if k not in o]
        if missing:
            errors.append(f"{where}: missing {', '.join(missing)}")
            continue
        extra = set(o) - set(FAMILY_REQUIRED) - {"perPerson", "reviewer"}
        if extra:
            errors.append(f"{where}: unexpected keys {', '.join(sorted(extra))}")
        if o["network"] not in ("in", "out", "both"):
            errors.append(f"{where}: network must be 'in', 'out' or 'both'")
        if o["limit"] not in FAMILY_LIMITS:
            errors.append(f"{where}: limit must be one of {', '.join(FAMILY_LIMITS)}")
        if o["mode"] not in FAMILY_MODES:
            errors.append(f"{where}: mode must be 'embedded' or 'aggregate'")
        if "perPerson" in o and (o["mode"] != "embedded" or not _num(o["perPerson"]) or o["perPerson"] <= 0):
            errors.append(f"{where}: perPerson must be a positive amount, and only with mode 'embedded'")
        nets = ("in", "out") if o["network"] == "both" else (o["network"],)
        for n in nets:
            key = (o["planId"], n, o["limit"])
            if key in seen:
                errors.append(f"{where}: duplicate family limit for this plan, network and limit")
            seen.add(key)
        c = o["citation"]
        if not isinstance(c, dict) or not c.get("document") or not c.get("page"):
            errors.append(f"{where}: citation needs a document and page")
        if not DATE_RX.match(str(o["reviewed"])):
            errors.append(f"{where}: reviewed must be a YYYY-MM-DD date")
        if "reviewer" in o and not str(o["reviewer"]).strip():
            errors.append(f"{where}: reviewer, if given, must not be empty")
        if not str(o["note"]).strip():
            errors.append(f"{where}: note must explain the rule")
    return entries, errors


def family_rule(o: dict) -> dict:
    """The compact rule stored with a plan's benefits."""
    c = o["citation"]
    rule = {"mode": o["mode"], "note": o["note"], "citation": c["document"] + ", page " + str(c["page"]),
            "url": c.get("url", ""), "reviewed": o["reviewed"]}
    if "perPerson" in o:
        rule["perPerson"] = o["perPerson"]
    return rule


# ---- amount corrections --------------------------------------------------------------
# A deductible, out-of-pocket maximum or account amount that the workbook gives wrongly for one
# plan, enrollment type and network, corrected from the brochure.
AMOUNT_FIELDS = ("deductible", "oopMax", "rxOopMax", "accountAmount")
ENROLLMENT_TYPES = ("Self", "Self Plus One", "Self & Family")
AMOUNT_REQUIRED = ("planId", "network", "enrollmentType", "field", "expect", "value", "citation", "reviewed", "note")


def load_amounts(overrides_dir: str, year: int) -> tuple[list[dict], list[str]]:
    """Read and validate ``amounts`` from the override file. Returns (entries, errors)."""
    path = os.path.join(overrides_dir, f"{year}.json")
    if not os.path.exists(path):
        return [], []
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    errors = []
    seen = set()
    entries = doc.get("amounts", [])
    for i, o in enumerate(entries):
        where = f"amount #{i + 1} ({o.get('planId')}, {o.get('network')}, {o.get('enrollmentType')}, {o.get('field')})"
        missing = [k for k in AMOUNT_REQUIRED if k not in o]
        if missing:
            errors.append(f"{where}: missing {', '.join(missing)}")
            continue
        extra = set(o) - set(AMOUNT_REQUIRED) - {"reviewer"}
        if extra:
            errors.append(f"{where}: unexpected keys {', '.join(sorted(extra))}")
        if o["network"] not in ("in", "out"):
            errors.append(f"{where}: network must be 'in' or 'out'")
        if o["enrollmentType"] not in ENROLLMENT_TYPES:
            errors.append(f"{where}: enrollmentType must be one of {', '.join(ENROLLMENT_TYPES)}")
        if o["field"] not in AMOUNT_FIELDS:
            errors.append(f"{where}: field must be one of {', '.join(AMOUNT_FIELDS)}")
        if not isinstance(o["expect"], dict) or set(o["expect"]) != {"raw"}:
            errors.append(f"{where}: expect must give the workbook's 'raw' text")
        if not _num(o["value"]):
            errors.append(f"{where}: value must be a dollar amount of 0 or more")
        key = (o["planId"], o["network"], o["enrollmentType"], o["field"])
        if key in seen:
            errors.append(f"{where}: duplicate correction for this amount")
        seen.add(key)
        c = o["citation"]
        if not isinstance(c, dict) or not c.get("document") or not c.get("page"):
            errors.append(f"{where}: citation needs a document and page")
        if not DATE_RX.match(str(o["reviewed"])):
            errors.append(f"{where}: reviewed must be a YYYY-MM-DD date")
        if "reviewer" in o and not str(o["reviewer"]).strip():
            errors.append(f"{where}: reviewer, if given, must not be empty")
        if not str(o["note"]).strip():
            errors.append(f"{where}: note must explain the correction")
    return entries, errors


def apply_amount(fld: dict, o: dict, errors: list[str]) -> dict:
    """Return the corrected amount field, or the original (and an error) if the workbook text no longer matches."""
    if clean(o["expect"]["raw"]) != fld["raw"]:
        errors.append(
            f"Amount correction for {o['planId']} {o['network']} {o['enrollmentType']} '{o['field']}' no longer matches "
            f"the source text (source now: {fld['raw']!r}). Review and update pipeline/overrides."
        )
        return fld
    c = o["citation"]
    return {"value": o["value"], "status": "amount", "raw": fld["raw"],
            "override": {"note": o["note"], "citation": c["document"] + ", page " + str(c["page"]),
                         "url": c.get("url", ""), "reviewed": o["reviewed"]}}


def index(entries: list[dict]) -> dict:
    return {(o["planId"], o["network"], o["field"], o.get("service")): o for o in entries}


def apply(term: dict, o: dict, errors: list[str]) -> dict:
    """Return the corrected term, or the original term (and an error) if the source text no longer matches."""
    exp = o["expect"]
    if clean(exp.get("raw")) != term["raw"] or clean(exp.get("details", "")) != term.get("details", ""):
        errors.append(
            f"Override for {o['planId']} {o['network']} '{o['field']}' no longer matches the source text "
            f"(source now: {term['raw']!r} / {term.get('details', '')!r}). Review and update pipeline/overrides."
        )
        return term
    out = dict(term)
    # Reset the calculable fields, then apply the reviewed values.
    out.update({"amount": None, "rate": None, "perDay": False, "capPerAdmission": None, "minPerUnit": None,
                "maxPerUnit": None, "deductible": "unspecified", "limit": None, "after": None, "plusCopay": None,
                "sepDeductible": None})
    out.update(o["term"])
    if out.get("plusCopay"):
        out["plusCopay"] = {"perDay": False, "capPerAdmission": None, **out["plusCopay"]}
    c = o["citation"]
    cite = c["document"] + ", page " + str(c["page"])
    out["confidence"] = "high"
    out["notes"] = [f"Corrected by manual review ({o['reviewed']}): {o['note']}"]
    out["override"] = {"note": o["note"], "citation": cite, "url": c.get("url", ""), "reviewed": o["reviewed"]}
    return out


def is_rx_field(field: str) -> bool:
    return bool(FIELD_RX.match(field))
