"""Parse semi-structured FEHB benefit text into calculable terms.

Every parsed term keeps the raw source text. Terms that cannot be interpreted
reliably are marked ``unresolved`` and are never converted to numbers silently.
"""
from __future__ import annotations

import re

MONEY = r"\$\s*([\d,]+(?:\.\d+)?)"

# --- value (cost-share) patterns -------------------------------------------------
_RE_COPAY = re.compile(r"^" + MONEY + r"\s*(?:copay(?:ment)?)?\.?$", re.I)
_RE_COINS = re.compile(r"^([\d.]+)\s*%\s*(?:coinsurance)?\.?$", re.I)
_RE_NOTHING = re.compile(r"^member pays nothing\.?$", re.I)
_RE_ALL = re.compile(r"^member pays all charges\.?$", re.I)
_RE_NA = re.compile(r"^not\s+applicable\.?$", re.I)

# --- additional-details qualifiers -------------------------------------------------
_RE_DED_WAIVED = re.compile(
    r"no deductible|deductible does not apply|deductible (?:is )?waived|not subject to (?:the )?deductible|"
    r"without (?:a |the )?deductible",
    re.I,
)
_RE_DED_APPLIES = re.compile(
    r"after (?:the |plan |in-network |out-of-network |meeting )?(?:\$[\d,]+(?:/\$[\d,]+)?\s*)?"
    r"(?:\w+ )?(?:deductible|ded\b)|deductible applies|deductible is met|after meeting|"
    r"calendar year deductible|plus deductible|\(deducti ble applies\)|subject to (?:the )?(?:calendar year )?deductible",
    re.I,
)
# "per day, up to $875 maximum", "$350 per day, up $1,050 maximum admission",
# "$100 copay per day per admission to a maximum of $500 per admission".
_RE_PER_DAY_CAP = re.compile(
    r"(?:\$[\d,]+\s*copay(?:ment)?\s*)?per day\b[^$.;]{0,40}?\b(?:up to|up|to)\s+(?:a\s+)?(?:maximum\s+(?:of\s+)?)?" + MONEY
    + r"(?:\s*maximum)?(?:\s*(?:per\s+)?(?:admission|admit|stay))?",
    re.I,
)
_RE_PER_DAY = re.compile(r"per day", re.I)
_RE_BALANCE = re.compile(r"difference between|billed (?:amount|charges)|balance bill", re.I)
_RE_NO_OON = re.compile(r"(?:not|n't) offer (?:any )?out[- ]of[- ]network|no out[- ]of[- ]network benefits", re.I)
_RE_WAIVED_IF_ADMITTED = re.compile(r"waived if (?:you are )?admitted|if you are admitted.*copay is waived", re.I)
_RE_VISIT_LIMIT = re.compile(r"(\d+)\s*(?:combined\s+)?visits?\b|limited to|up to (?:a )?(?:combined )?\d+", re.I)
_RE_FIRST_FREE = re.compile(r"(\d+)\s*(?:visits?\s*)?for free", re.I)

# "$20 PCP/$35 Specialist cost share", "$25 PCP visit; $40 specialist visit".
_RE_PCP_SPEC = re.compile(
    r"\$([\d,]+)\s*(?:pcp|primary care)(?: office)?(?: visit)?\s*[/;,]\s*\$([\d,]+)\s*specialist(?: office)?(?: visit)?(?: cost[- ]share)?",
    re.I,
)
# "(nothing for children through age 17)", "$0 for children thru age 17", "nothing from infancy through age 4".
_RE_CHILDREN = re.compile(r"\(?[^.;()]*\b(?:children|infancy)\b[^.;()]*\)?", re.I)

# Phrases that describe the benefit but do not change the modeled calculation.
_BENIGN = [
    re.compile(p, re.I)
    for p in [
        r"of (?:our |the )?plan\s*allowan\s*ce",
        r"of (?:our |the )?(?:plan'?s? )?allowance",
        r"per (?:office |specialty care office |specialist |primary care )?visit",
        r"per (?:test|admission|admit|stay|occurrence|service|item|surgery|procedure)(?: or procedure)?",
        r"prior auth\w*[^.;]*",
        r"plan provisions apply",
        r"see brochure",
        r"coinsurance applies to eligible charge",
        r"\(see [^)]*\)",
        r"in-network cost-sharing applies",
        r"private room rate",
        r"semiprivate",
        r"prior approval[^.;]*",
        r"pre-?certification[^.;]*",
        r"covered as medically necessary",
        r"then coinsurance",
        r"(?:your )?cost[- ]shar\w* (?:responsibilities )?(?:are|is) no greater than (?:for )?(?:any )?other[^.;]*",
        r"same as (?:any )?other (?:covered )?(?:illness|condition)[^.;]*",
        r"benefits may vary depending on services rendered",
        r"per (?:[a-z]+ ){0,3}(?:admission|visit|stay)",
        r"per facility",
        r"in a physician'?s office",
    ]
]


def _money(s: str) -> float:
    return float(s.replace(",", ""))


def clean(v) -> str:
    if v is None:
        return ""
    s = str(v).replace(" ", " ").strip()
    return re.sub(r"\s+", " ", s)


def parse_money_field(raw) -> dict:
    """Parse a dollar field such as a deductible or OOP maximum.

    Returns {value, status, raw}; status is one of
    ``amount`` (value set), ``na`` (source says Not applicable), ``missing`` (blank),
    ``unparsed`` (anything else).
    """
    s = clean(raw)
    if not s:
        return {"value": None, "status": "missing", "raw": ""}
    if _RE_NA.match(s):
        return {"value": None, "status": "na", "raw": s}
    m = re.match(r"^" + MONEY + r"(?:\s*maximum)?$", s, re.I)
    if m:
        return {"value": _money(m.group(1)), "status": "amount", "raw": s}
    if s.lower() in ("no", "none"):
        return {"value": None, "status": "na", "raw": s}
    return {"value": None, "status": "unparsed", "raw": s}


def parse_cost_share(value: str) -> dict:
    """Parse the core cost-share text (without details)."""
    v = clean(value)
    if not v:
        return {"type": "missing"}
    if _RE_NOTHING.match(v):
        return {"type": "nothing"}
    if _RE_ALL.match(v):
        return {"type": "all"}
    if _RE_NA.match(v):
        return {"type": "not_applicable"}
    m = _RE_COPAY.match(v)
    if m:
        return {"type": "copay", "amount": _money(m.group(1))}
    m = _RE_COINS.match(v)
    if m:
        return {"type": "coinsurance", "rate": round(float(m.group(1)) / 100.0, 4)}
    return {"type": "unparsed"}


def parse_term(value, details=None) -> dict:
    """Parse a benefit value plus its additional-details text into a term."""
    raw = clean(value)
    det = clean(details)
    base = parse_cost_share(raw)
    term = {
        "raw": raw,
        "details": det,
        "type": base["type"],
        "amount": base.get("amount"),
        "rate": base.get("rate"),
        "perDay": False,
        "capPerAdmission": None,
        "deductible": "unspecified",
        "balanceBilling": False,
        "confidence": "high",
        "notes": [],
    }
    if term["type"] in ("missing", "unparsed"):
        term["type"] = "unresolved"
        term["confidence"] = "unresolved"
        term["notes"].append("No benefit value in source" if not raw else "Benefit text not recognized")
        return term

    if not det:
        return term

    low = det.lower()
    residual = low
    recognized = False

    if _RE_NO_OON.search(low):
        term["notes"].append("Plan states it has no out-of-network benefits")
        recognized = True
        residual = _RE_NO_OON.sub(" ", residual)

    if _RE_DED_WAIVED.search(low):
        term["deductible"] = "waived"
        recognized = True
        residual = _RE_DED_WAIVED.sub(" ", residual)
    elif _RE_DED_APPLIES.search(low):
        term["deductible"] = "applies"
        recognized = True
        residual = _RE_DED_APPLIES.sub(" ", residual)

    m = _RE_PER_DAY_CAP.search(low)
    if m and term["type"] == "copay":
        term["perDay"] = True
        term["capPerAdmission"] = _money(m.group(1))
        recognized = True
        residual = _RE_PER_DAY_CAP.sub(" ", residual)
    elif _RE_PER_DAY.search(low) and term["type"] == "copay":
        term["perDay"] = True
        recognized = True
        residual = _RE_PER_DAY.sub(" ", residual)
        term["notes"].append("Per-day copay with no stated admission maximum")

    if _RE_BALANCE.search(low):
        term["balanceBilling"] = True
        recognized = True
        term["notes"].append("Balance billing may apply (member may owe the difference between billed and allowed charges)")
        residual = re.sub(r"[^.;]*(?:difference between|billed)[^.;]*", " ", residual)

    if _RE_WAIVED_IF_ADMITTED.search(low):
        term["notes"].append("Copay waived if admitted; estimate assumes no admission from this visit")
        recognized = True
        residual = _RE_WAIVED_IF_ADMITTED.sub(" ", residual)

    m = _RE_FIRST_FREE.search(low)
    if m:
        term["notes"].append(f"First {m.group(1)} visit(s) may be free; not modeled")
        term["confidence"] = "low"
        recognized = True
        residual = residual.replace(m.group(0), " ")

    if _RE_VISIT_LIMIT.search(low):
        term["notes"].append("Visit or day limits apply (see source text); limits are not enforced in the estimate")
        recognized = True
        residual = re.sub(r"[^.;]*(?:visits?|limited to|up to)[^.;]*", " ", residual)

    m = _RE_PCP_SPEC.search(low)
    if m and term["type"] == "copay" and term["amount"] in (_money(m.group(1)), _money(m.group(2))):
        term["notes"].append("Cost share differs for primary care and specialist providers; the estimate uses the source value")
        recognized = True
        residual = _RE_PCP_SPEC.sub(" ", residual)

    if _RE_CHILDREN.search(low):
        term["notes"].append("Lower cost sharing for children is not modeled; the estimate uses the adult amount")
        recognized = True
        residual = _RE_CHILDREN.sub(" ", residual)

    for rx in _BENIGN:
        if rx.search(residual):
            recognized = True
            residual = rx.sub(" ", residual)

    # Whatever remains after removing recognized phrases, numbers and filler.
    leftover = re.sub(r"\$?[\d,./%]+|\b(?:and|any|the|our|of|plus|then|per|for|a|an|is|to|with|by|in|on|each|calendar|year|self|family|one|&)\b|[^a-z]+", " ", residual)
    leftover = leftover.strip()
    if leftover and len(leftover) > 3:
        term["notes"].append("Additional conditions in source text are not fully modeled")
        if term["confidence"] == "high":
            term["confidence"] = "low"
    elif term["confidence"] == "high" and term["deductible"] == "unspecified" and recognized:
        term["confidence"] = "high"

    if re.search(r"then\s+[\d.]+\s*%", low) and term["type"] == "copay":
        term["notes"].append("Copay followed by coinsurance; only the copay is modeled")
        term["confidence"] = "low"
    if re.search(r"hospital deductible|facility deductible|admission deductible", low):
        term["notes"].append("Separate facility/hospital deductible is not modeled")
        term["confidence"] = "low"

    return term


# --- prescription tiers ---------------------------------------------------------

RX_LABEL_TO_CATEGORY = {
    "$0 preventive drugs and vaccines": "preventive",
    "preferred generic": "generic",
    "generic": "generic",
    "preferred brand": "preferredBrand",
    "non-preferred brand": "nonPreferred",
    "non-preferred drugs": "nonPreferred",
    "preferred specialty tier": "specialty",
    "specialty tier": "specialty",
    "injectable drugs": "specialty",
}

# Order of preference when a plan has more than one label for a category.
RX_LABEL_PREFERENCE = [
    "$0 preventive drugs and vaccines",
    "preferred generic",
    "generic",
    "preferred brand",
    "non-preferred brand",
    "non-preferred drugs",
    "preferred specialty tier",
    "specialty tier",
    "injectable drugs",
]


def parse_rx_tier(raw) -> dict | None:
    s = clean(raw)
    if not s:
        return None
    if " - " not in s:
        return {"label": s, "category": None, "term": parse_term(""), "raw": s}
    label, share = s.rsplit(" - ", 1)
    label = label.strip()
    term = parse_term(share)
    term["raw"] = s
    return {"label": label, "category": RX_LABEL_TO_CATEGORY.get(label.lower()), "term": term, "raw": s}


def rx_categories(tiers: list[dict | None]) -> tuple[dict, list[str]]:
    """Select one term per drug category from a plan's tier list.

    Returns (categories, unmapped_labels). Each category entry records the tier number
    and label used, plus any alternatives, so the choice is visible to the user.
    """
    by_label: dict[str, list] = {}
    unmapped = []
    for idx, t in enumerate(tiers):
        if not t:
            continue
        if t["category"] is None:
            unmapped.append(t["label"])
            continue
        by_label.setdefault(t["label"].lower(), []).append((idx, t))

    out: dict[str, dict] = {}
    for label in RX_LABEL_PREFERENCE:
        cat = RX_LABEL_TO_CATEGORY[label]
        for idx, t in by_label.get(label, []):
            usable = t["term"]["type"] not in ("not_applicable", "unresolved")
            existing = out.get(cat)
            if existing is None or (not existing["usable"] and usable):
                out[cat] = {"tier": idx, "label": t["label"], "term": t["term"], "usable": usable, "alternatives": []}
            else:
                existing["alternatives"].append(f"Tier {idx}: {t['raw']}")
    for cat, entry in out.items():
        if entry["alternatives"]:
            entry["term"]["notes"].append(
                f"Uses Tier {entry['tier']} ({entry['label']}); other tiers in this category: " + "; ".join(entry["alternatives"])
            )
        if not entry["usable"]:
            entry["term"] = dict(entry["term"])
            entry["term"]["type"] = "unresolved"
            entry["term"]["confidence"] = "unresolved"
            entry["term"]["notes"] = entry["term"]["notes"] + ["Tier listed as Not applicable"]
        del entry["usable"]
        del entry["alternatives"]
    return out, unmapped
