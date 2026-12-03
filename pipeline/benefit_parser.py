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
    r"no deductible|deductible does not apply|(?:plan )?deductible (?:is )?waived|not subject to (?:the )?deductible|"
    r"without (?:a |the )?deductible",
    re.I,
)
_RE_DED_APPLIES = re.compile(
    r"after (?:the |plan |in-network |out-of-network |meeting )?(?:\$[\d,]+(?:/\$[\d,]+)?\s*)?"
    r"(?:\w+ )?(?:deductible|ded\b)|deductible applies|deductible is met|after meeting|"
    r"calendar year deductible|plus deductible|\(deducti ble applies\)|subject to (?:the )?(?:calendar year )?deductible",
    re.I,
)
# "per day, up to $875 maximum", "$250 per day; up to $750 per admission", "$350 per day, up $1,050 maximum admission",
# "$100 copay per day per admission to a maximum of $500 per admission".
_RE_PER_DAY_CAP = re.compile(
    r"(?:\$[\d,]+\s*copay(?:ment)?\s*)?per day\b[;,]?[^$.;]{0,40}?\b(?:up to|up|to)\s+(?:a\s+)?(?:maximum\s+(?:of\s+)?)?" + MONEY
    + r"(?:\s*maximum)?(?:\s*(?:per\s+)?(?:admission|admit|stay))?",
    re.I,
)
_RE_PER_DAY = re.compile(r"per day|/\s*day\b", re.I)
# "$250/Day for up to 4 days", "per day copay up to 5 days", "$175/day copayup to 5 days"
# Also "$250 per day, days 1-6" and "Per day for days 1-6".
_RE_PER_DAY_DAYS = re.compile(
    r"(?:per day|/\s*day)\b(?:[^.;$]{0,25}?up\s*to\s+(\d+)\s+days|[,;]?\s*(?:for )?days\s*1\s*-\s*(\d+))", re.I)
# "Copays range from $30-$50", "Services range from $0 to $1", "Services range from $0 to 20%".
_RE_RANGE = re.compile(r"(?:copays?|services|costs?) ranges? from \$([\d,]+)\s*(?:-|to)\s*\$?([\d,]+)(%)?(?: depending on the service)?", re.I)
_RE_BALANCE = re.compile(r"difference between|billed (?:amount|charges)|balance bill", re.I)
_RE_NO_OON = re.compile(r"(?:not|n't) offer (?:any )?out[- ]of[- ]network|no out[- ]of[- ]network benefits", re.I)
_RE_WAIVED_IF_ADMITTED = re.compile(
    r"(?:(?:er )?cop\w*(?: is)? )?waived if (?:you are )?(?:admitted|inpatient admission occurs)|if you are admitted.*copay is waived", re.I)
_RE_VISIT_LIMIT = re.compile(r"(\d+)\s*(?:combined\s+)?visits?\b|limited to|up to (?:a )?(?:combined )?\d+", re.I)

# Numeric visit limits: "60 visits per person, per calendar year", "Up to a combined 60 visits per calendar year",
# "limited to 50 combined visits", "24 visit limit", "12 visit maximum", "20 Visit/Year Limit",
# "Up to 20 treatments per calendar year", "30 visits a year".
_VISIT = r"(?:treatment sessions?|visits?|treatments?)"
_RE_LIMIT = re.compile(
    r"(?:(?:up\s*to|limited to|for up to)\s+(?:a\s+)?(?:combined\s+)?(\d+)\s+(?:combined\s+)?(?:[a-z]+\s+){0,2}?" + _VISIT + r"\b"
    r"|(\d+)\s+(?:combined\s+)?" + _VISIT + r"\s+(?:per\s+(?:person|member|calendar year|year|benefit period)|a year)"
    r"|(\d+)\s+visit\s*(?:/\s*year\s+)?(?:limit|maximum)"
    r"|(\d+)\s+combined\s+visits)",
    re.I,
)
# Limits the engine cannot enforce: per condition, by time, or split by therapy type.
_RE_LIMIT_UNENFORCEABLE = re.compile(r"per condition|consecutive months?|habilitative and up to|for each", re.I)
# "preauthorization required after 20 visits" is an approval rule, not a limit.
_RE_AUTH_AFTER = re.compile(r"(?:pre)?authori[sz]ation (?:is )?required after \d+ visits?", re.I)
_RE_THERAPY_NAMES = {
    "physicalTherapy": re.compile(r"physical|\bpt\b", re.I),
    "occupationalTherapy": re.compile(r"occupat|\bot\b", re.I),
    "speechTherapy": re.compile(r"speech|\bst\b", re.I),
}

_NUMWORD = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10}
_NUM = r"(\d+|one|two|three|four|five|six|seven|eight|nine|ten)"
# Visit thresholds: a different cost share applies after the first N units.
_RE_FREE_THEN = re.compile(r"(\d+)\s*(?:visits?\s*)?for free;?\s*then\s+([\d.]+)\s*%\s*(after (?:the |in-network )?deductible)?", re.I)
_RE_NTH_ON = re.compile(
    r"([\d.]+)\s*%([^.;]*?)for the (\d+)(?:st|nd|rd|th) and subsequent visits",
    re.I,
)
_RE_FIRST_N_THEN = re.compile(
    r"first\s+" + _NUM + r"\s+visits?[,;]?\s*(no deductible\s*)?(?:then|subsequent visits)?\s*([\d.]+)\s*%\s*coinsurance"
    r"(\s*deductible applies thereafter)?",
    re.I,
)
# A copay charged in addition to coinsurance: "($200/day, up to 5 days)", "Plus $300 Copayment".
_RE_PLUS_DAY_COPAY = re.compile(r"\$([\d,]+)\s*(?:copay(?:ment)?\s*)?(?:/\s*day|per day)[,\s]*up\s*to\s+(\d+)\s+days", re.I)
_RE_PLUS_COPAY = re.compile(r"plus\s+\$([\d,]+)\s*copay(?:ment)?", re.I)
# "$500 annual hospital deductible ...", "$500 hospital deductible for inpatient and outpatient hospital services combined"
_RE_HOSPITAL_DED = re.compile(r"\$([\d,]+)\s*(?:annual\s+)?hospital deductible(?: for inpatient (?:&|and) outpatient(?: hospital services)? combined)?", re.I)

# "$20 PCP/$35 Specialist cost share", "$25 PCP visit; $40 specialist visit".
_RE_PCP_SPEC = re.compile(
    r"\$([\d,]+)\s*(?:pcp|primary care)(?: office)?(?: visit)?\s*[/;,]\s*\$([\d,]+)\s*specialist(?: office)?(?: visit)?(?: cost[- ]share)?",
    re.I,
)
# "(nothing for children through age 17)", "$0 for children thru age 17", "nothing from infancy through age 4".
_RE_CHILDREN = re.compile(r"\(?[^.;()]*\b(?:children|infancy)\b[^.;()]*\)?", re.I)

# Known simplifications: the source gives a different cost share for part of the service, or for
# some people or places. The estimate keeps the source value and says so in a note (methodology §10).
# An optional third item limits a rule to terms of those types (a copay for labs next to
# coinsurance for X-rays is a different kind of cost share and stays low confidence).
_SIMPLIFICATIONS = [
    (re.compile(p[0], re.I), p[1], p[2] if len(p) > 2 else None)
    for p in [
        (r"(?:\$[\d,]+|nothing)\s*(?:per procedure |per department visit )?(?:for |per )?(?:procedure for )?x-?rays?"
         r"(?: per department visit)?|(?:\$[\d,]+|nothing)\s*(?:for )?(?:routine )?(?:labs?|blood tests? and urinalysis)\b|"
         r"\(?member pays nothing for lab\)?|\(?\$[\d,]+ copay for lab\)?|forxrays:?\s*copayment\s*\$[\d,]+",
         "Lab tests and X-rays have different cost shares; the estimate uses the source value for both", ("copay", "nothing")),
        (r"(?:\$[\d,]+|nothing)\s*(?:per )?(?:primary care )?group (?:therapy )?(?:office )?visit|\$[\d,]+ group therapy|"
         r"nothing (?:per|for) group therapy(?: office visit)?|\$[\d,]+ per office visit for group therapy|"
         r"per office visit for individual therapy",
         "Group visits cost less; the estimate uses the individual visit cost"),
        (r"\$[\d,]+\s*(?:copayment )?(?:for a specialist|per visit to specialists|for specialists|for specialty care|"
         r"per specialty care(?: office)?(?: visit)?)|for primary care providers",
         "Cost share differs for primary care and specialist providers; the estimate uses the source value"),
        (r"\$0 copay (?:under age \d+|ages? \d+\s*-\s*\d+)[^.;]*",
         "Lower cost sharing for children is not modeled; the estimate uses the adult amount"),
        (r"no cost when related to (?:an )?accidental injury[^.;]*",
         "No cost for accidental injury care within 72 hours is not modeled"),
        (r"(?:in area\s*/\s*)?(?:\$[\d,]+|[\d.]+%\s*coinsurance)\s*out of area|in and out of area|"
         r"out of area:? (?:\$[\d,]+ copayment|[\d.]+% coinsurance)",
         "Out-of-area care costs differently; the estimate uses the in-area cost"),
        (r"\$[\d,]+ per visit for virtual urgent care visit",
         "Virtual visits cost less; the estimate uses the in-person cost"),
        (r"\$0 copay for services rendered in salus(?: urgent)? facility|"
         r"if labcorp or quest diagnostics performs your covered lab services,? you pay nothing",
         "Lower cost at specific facilities or labs is not modeled; the estimate uses the standard cost"),
        (r"(?:nothing|\$[\d,]+(?: after the deductible)?)\s*(?:per |for )maternity care(?: delivery)?(?: per admission)?|"
         r"\$[\d,]+ for maternity",
         "Maternity stays have their own cost share, used in the childbirth estimate"),
        (r"nothing for breast pump, supplies,? and (?:home )?uv light box|covers breastfeeding pump, supplies,? and home uv light box|"
         r"nothing for breast mris?|no charge for (?:the )?(?:first two )?maternity ultrasounds",
         "Some specific items cost less; the estimate uses the general cost"),
    ]
]

# Typos in the source text, fixed before matching.
_TYPOS = [("deductilble", "deductible"), ("surery", "surgery"), ("outpatie nt", "outpatient"), ("adminss ion", "admission"),
          ("copaym ent", "copayment"), ("accident al", "accidental"), ("emerge ncy", "emergency"), ("office isit", "office visit"),
          ("ultra sounds", "ultrasounds")]

# Phrases that describe the benefit but do not change the modeled calculation.
_BENIGN = [
    re.compile(p, re.I)
    for p in [
        r"based on semi-?private room rate",  # before "semiprivate" below, which would leave "based on"
        r"please see the [^.]*brochure for (?:additional|more) (?:details|information)",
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
        r"then\s*(?:[\d.]+\s*%\s*)?(?:coinsurance|of (?:inpatient )?charges)",
        r"(?:your )?cost[- ]shar\w* (?:responsibilities )?(?:are|is) no greater than (?:for )?(?:any )?other[^.;]*",
        r"same as (?:any )?other (?:covered )?(?:illness|condition)[^.;]*",
        r"benefits may vary depending on services rendered",
        r"per (?:[a-z]+ ){0,3}(?:admission|visit|stay)",
        r"per facility",
        r"in a physician'?s office",
        r"(?:your )?benefits?/?(?:services)? may be denied",
        r"(?:and/or )?quantity limits may apply",
        r"pre-?authori[sz]ation[^.;]*",
        r"some(?: but not all)? (?:services|tests?) requires? (?:a )?pa\b",
        r"(?:pcp )?referral required",
        r"through [a-z ]+? providers only",
        r"tier 1 provider",
        r"cost share applies (?:to all outpatient services|regardless of place of service[^.;]*)",
        r"telehealth services are provided by network providers[^.;]*",
        r"\ber facility\b",
        r"per (?:member|person) per (?:visit|hospitalization)",
        r"per body part",
        r"toward rental or purchase",
        r"other outpatient surgery costs is interpreted to mean[^.]*(?:\.[^.]*additional items)?",
        r"included in (?:the )?(?:\$[\d,]+ )?(?:facility |outpatient surgery |specialty office visit )cop\w*"
        r"(?: when outpatient surgery is performed)?",
        r"^\s*included\s*$",
        r"[^.;]*must be prescribed by[^.;]*",
        r"[^.;]*reserves the right to[^.;]*",
        r"[^.;]*authorized in advance by[^.;]*",
        r"copay applicable to office or virtual visit",
        r"(?:^|(?<=[.;]))\s*(?:specialist )?office visit\s*(?=[.;]|$)",
        r"for maternity care",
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
    for bad, good in _TYPOS:
        low = low.replace(bad, good)
    residual = low
    recognized = False
    # A details cell that says only "after" means after the deductible.
    if low.strip(" .") == "after":
        term["deductible"] = "applies"
        return term

    # Visit thresholds are read first and removed from the text, so their "after the deductible"
    # wording is not mistaken for the base term's deductible rule.
    after = None
    m = _RE_FREE_THEN.search(low)
    if m:
        after = {"units": int(m.group(1)),
                 "term": {"type": "coinsurance", "rate": round(float(m.group(2)) / 100, 4),
                          "deductible": "applies" if m.group(3) else "unspecified"}}
        term.update({"type": "nothing", "amount": None, "rate": None})
    else:
        m = _RE_NTH_ON.search(low)
        if m and term["type"] in ("copay", "nothing"):
            after = {"units": int(m.group(3)) - 1,
                     "term": {"type": "coinsurance", "rate": round(float(m.group(1)) / 100, 4),
                              "deductible": "applies" if re.search(r"deductible", m.group(2)) else "unspecified"}}
        else:
            m = _RE_FIRST_N_THEN.search(low)
            if m and term["type"] in ("copay", "nothing"):
                n = m.group(1).lower()
                after = {"units": int(n) if n.isdigit() else _NUMWORD[n],
                         "term": {"type": "coinsurance", "rate": round(float(m.group(3)) / 100, 4),
                                  "deductible": "applies" if m.group(4) else "unspecified"}}
                if m.group(2):
                    term["deductible"] = "waived"
    if after:
        term["after"] = after
        recognized = True
        low = low.replace(m.group(0), " ")
        residual = low

    # Separate hospital deductible.
    m = _RE_HOSPITAL_DED.search(low)
    if m:
        term["sepDeductible"] = {"amount": _money(m.group(1)), "key": "hospital"}
        recognized = True
        low = low.replace(m.group(0), " ")
        residual = low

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

    m = _RE_PLUS_DAY_COPAY.search(low)
    m2 = _RE_PLUS_COPAY.search(low)
    if term["type"] == "coinsurance" and (m or m2):
        if m:
            amt = _money(m.group(1))
            term["plusCopay"] = {"amount": amt, "perDay": True, "capPerAdmission": amt * int(m.group(2))}
        else:
            term["plusCopay"] = {"amount": _money(m2.group(1)), "perDay": False, "capPerAdmission": None}
        recognized = True
        residual = residual.replace((m or m2).group(0), " ")
        low = low.replace((m or m2).group(0), " ")

    m_days = _RE_PER_DAY_DAYS.search(low)
    m = _RE_PER_DAY_CAP.search(low)
    if m_days and term["type"] == "copay":
        term["perDay"] = True
        term["capPerAdmission"] = term["amount"] * int(m_days.group(1) or m_days.group(2))
        recognized = True
        residual = residual.replace(m_days.group(0), " ")
        residual = _RE_PER_DAY.sub(" ", residual)
        low = low.replace(m_days.group(0), " ")  # the day count is enforced by the cap, not a visit limit
    elif m and term["type"] == "copay":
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

    m = _RE_AUTH_AFTER.search(low)
    if m:
        term["notes"].append("Prior approval is needed after some visits; no visit limit is applied")
        recognized = True
        residual = residual.replace(m.group(0), " ")
        low = low.replace(m.group(0), " ")

    m = _RE_LIMIT.search(low)
    if m and term["type"] in ("copay", "coinsurance", "nothing"):
        units = int(next(g for g in m.groups() if g))
        recognized = True
        if _RE_LIMIT_UNENFORCEABLE.search(low):
            term["notes"].append("A visit limit applies per condition or period; it is not enforced in the estimate")
            residual = re.sub(r"[^.;]*(?:per condition|consecutive months?|habilitative|for each)[^.;]*", " ", residual)
        else:
            mentions = sorted(k for k, rx in _RE_THERAPY_NAMES.items() if rx.search(low))
            term["limit"] = {"units": units, "combined": bool(re.search(r"combined", low)) or len(mentions) >= 2,
                             "mentions": mentions}
        residual = residual.replace(m.group(0), " ")
        # Drop the limit's own qualifiers ("per person, per calendar year", "combined with ... therapy").
        residual = re.sub(r"per (?:person|member|calendar (?:year|yr)|year|benefit period)|calendar (?:year|yr)|annually|"
                          r"a year|per benefit period|combined(?: benefit)?(?: (?:with|for))?[^.;]*?(?:therap(?:y|ies)|ot|pt|st)\b\)?|"
                          r"(?:for )?(?:pt|ot|st)(?:[,/ ]+(?:and )?(?:pt|ot|st))+(?: and habilitation)?(?: services)?|habilitation|"
                          r"for (?:physical|occupational|speech)[^.;]*therapy|if determined medically necessary|"
                          r"\(?combin\s?ed[^.;)]*?(?:therap\w*|ot|pt|st)\b\s*\)?|with (?:physical|occupational|speech)[^.;]*?therap\w*|"
                          r"(?:\b(?:pt|ot|st)\b[,/ ]*(?:and\s+)?){2,}(?:services)?|ptotst|"
                          r"(?:for )?combined alternative care services|combined with acupuncture|\bcombined\b", " ", residual)
    elif _RE_VISIT_LIMIT.search(low):
        term["notes"].append("Visit or day limits apply (see source text); limits are not enforced in the estimate")
        recognized = True
        residual = re.sub(r"[^.;]*(?:visits?|limited to|up to)[^.;]*", " ", residual)

    m = _RE_PCP_SPEC.search(low)
    if m and term["type"] == "copay" and term["amount"] in (_money(m.group(1)), _money(m.group(2))):
        term["notes"].append("Cost share differs for primary care and specialist providers; the estimate uses the source value")
        recognized = True
        residual = _RE_PCP_SPEC.sub(" ", residual)

    # A range of copays ("Copays range from $30-$50 depending on the service") means the column mixes services
    # priced differently. Until a brochure override settles it, use the high end and keep the term low confidence.
    m = _RE_RANGE.search(low)
    if m:
        lo, hi, pct = m.group(1), m.group(2), m.group(3)
        if term["type"] in ("copay", "nothing") and not pct:
            hi_amt = _money(hi)
            if hi_amt > (term["amount"] or 0):
                term["type"], term["amount"] = "copay", hi_amt
            term["notes"].append(f"The source gives a range (${lo}-${hi}); the estimate uses the high end until the brochure is reviewed")
        else:
            term["notes"].append(f"The source gives a range ({m.group(0).split('from', 1)[-1].strip()}); the estimate uses the main value")
        term["confidence"] = "low"
        recognized = True
        residual = residual.replace(m.group(0), " ")

    if _RE_CHILDREN.search(low):
        term["notes"].append("Lower cost sharing for children is not modeled; the estimate uses the adult amount")
        recognized = True
        residual = _RE_CHILDREN.sub(" ", residual)

    for rx, note, types in _SIMPLIFICATIONS:
        if rx.search(residual) and (types is None or term["type"] in types):
            recognized = True
            if note not in term["notes"]:
                term["notes"].append(note)
            residual = rx.sub(" ", residual)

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

    if not after and re.search(r"then\s+[\d.]+\s*%", low) and term["type"] == "copay":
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


# ---- lab tests vs X-rays -----------------------------------------------------------------
# OPM's "Diagnostic Tests" column covers both lab tests and X-rays/ultrasounds. Some plans state a
# different cost share for one of them in the details text; the main value is then the other one.
_RE_XRAY_SHARE = re.compile(
    r"(\$[\d,]+|nothing)\s*(?:copay(?:ment)?\s*)?(?:per (?:visit|procedure)\s*)?(?:for\s*)?x-?rays?\b"
    r"(?:,? ultrasound,? ekg/eeg/echo)?(?: per department visit)?|forxrays:?\s*copayment\s*(\$[\d,]+)", re.I)
_RE_LAB_SHARE = re.compile(
    r"(\$[\d,]+|nothing)\s*(?:for\s*)?(?:routine\s*)?(?:labs?\b|blood tests? and urinalysis)|"
    r"\(?member pays (nothing) for lab\)?|\(?(\$[\d,]+) copay for lab\)?", re.I)


def _share_term(base: dict, amount: float, which: str) -> dict:
    t = dict(base)
    t.update({"amount": None, "rate": None, "perDay": False, "capPerAdmission": None, "deductible": "unspecified",
              "minPerUnit": None, "maxPerUnit": None, "plusCopay": None, "after": None})
    if amount == 0:
        t["type"] = "nothing"
    else:
        t["type"], t["amount"] = "copay", amount
    t["notes"] = list(base["notes"]) + [f"{which} cost share taken from the source details"]
    return t


def split_lab_xray(value, details) -> dict | None:
    """Separate lab-test and X-ray cost shares from one Diagnostic Tests entry.

    Returns {"labs": term, "xray": term}, or None when the source gives one cost share for both.
    The service the details name gets the stated amount; the other keeps the main value.
    """
    det = clean(details)
    if not det:
        return None
    mx, ml = _RE_XRAY_SHARE.search(det), _RE_LAB_SHARE.search(det)
    if not mx and not ml:
        return None
    rest = det
    for m in (mx, ml):
        if m:
            rest = rest.replace(m.group(0), " ")
    rest = re.sub(r"^[\s;,.]+|[\s;,.]+$", "", re.sub(r"\s*[;,]\s*(?=[;,]|$)", "", rest))
    base = parse_term(value, rest)
    base["details"] = det
    amt = lambda m: next(0.0 if g.lower() == "nothing" else _money(g.lstrip("$")) for g in m.groups() if g)
    labs = _share_term(base, amt(ml), "Lab test") if ml else base
    xray = _share_term(base, amt(mx), "X-ray") if mx else base
    return {"labs": labs, "xray": xray}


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
