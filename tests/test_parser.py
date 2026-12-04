"""Unit tests for the benefit parser. Run: python3 -m unittest discover -s tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
import json  # noqa: E402
import tempfile  # noqa: E402

from benefit_parser import parse_money_field, parse_rx_tier, parse_term, rx_categories, split_lab_xray  # noqa: E402
import overrides as ovr  # noqa: E402


class TermTests(unittest.TestCase):
    def test_copay(self):
        t = parse_term("$35 Copayment")
        self.assertEqual((t["type"], t["amount"], t["confidence"]), ("copay", 35.0, "high"))

    def test_bare_dollar_and_percent(self):
        self.assertEqual(parse_term("$75")["type"], "copay")
        self.assertEqual(parse_term("20%")["rate"], 0.2)

    def test_coinsurance(self):
        t = parse_term("20% Coinsurance", "of our Plan Allowance")
        self.assertEqual((t["type"], t["rate"], t["confidence"]), ("coinsurance", 0.2, "high"))

    def test_nothing_all_na(self):
        self.assertEqual(parse_term("Member Pays Nothing")["type"], "nothing")
        self.assertEqual(parse_term("Member Pays All Charges")["type"], "all")
        self.assertEqual(parse_term("Not applicable")["type"], "not_applicable")

    def test_missing_and_unrecognized_are_unresolved(self):
        self.assertEqual(parse_term("")["type"], "unresolved")
        t = parse_term("Varies by provider")
        self.assertEqual((t["type"], t["confidence"]), ("unresolved", "unresolved"))

    def test_deductible_applies(self):
        for d in ["after deductible", "Deductible applies.", "$1,750/$3,500 Calendar Year Deductible", "after plan deductible is met."]:
            self.assertEqual(parse_term("$0 Copayment", d)["deductible"], "applies", d)

    def test_deductible_waived_wins(self):
        self.assertEqual(parse_term("$25 Copayment", "No deductible")["deductible"], "waived")
        self.assertEqual(parse_term("15% Coinsurance", "of our Plan allowance (no deductible)")["deductible"], "waived")

    def test_per_day_with_cap(self):
        t = parse_term("$500 Copayment", "Per day, up to $3500 per admission, precertification required.")
        self.assertTrue(t["perDay"])
        self.assertEqual(t["capPerAdmission"], 3500.0)

    def test_balance_billing_flag(self):
        t = parse_term("40% Coinsurance", "of our Plan allowance and any difference between our allowance and the billed amount")
        self.assertTrue(t["balanceBilling"])

    def test_unmodeled_condition_is_low_confidence(self):
        t = parse_term("$10 Copayment", "Waived for members who complete the wellness program")
        self.assertEqual(t["confidence"], "low")

    def test_raw_text_retained(self):
        t = parse_term("$35 Copayment", "per visit")
        self.assertEqual((t["raw"], t["details"]), ("$35 Copayment", "per visit"))


class MoneyFieldTests(unittest.TestCase):
    def test_statuses(self):
        self.assertEqual(parse_money_field("$1,500"), {"value": 1500.0, "status": "amount", "raw": "$1,500"})
        self.assertEqual(parse_money_field("Not applicable")["status"], "na")
        self.assertEqual(parse_money_field(None)["status"], "missing")
        self.assertEqual(parse_money_field("$0")["value"], 0.0)
        self.assertEqual(parse_money_field("$1,000 Maximum")["value"], 1000.0)
        self.assertEqual(parse_money_field("see brochure")["status"], "unparsed")


class RxTests(unittest.TestCase):
    def test_split_label(self):
        t = parse_rx_tier("Preferred Generic - $10 Copayment")
        self.assertEqual((t["label"], t["category"], t["term"]["amount"]), ("Preferred Generic", "generic", 10.0))

    def test_category_by_label_not_tier_number(self):
        # Tier 3 is "Preferred Brand" in one plan and "Non-Preferred Drugs" in another.
        tiers = [parse_rx_tier(x) for x in [
            "$0 preventive drugs and vaccines - $0 Copayment", "Generic - $10 Copayment", "Generic - Not applicable",
            "Preferred Brand - $40 Copayment", "Non-Preferred Drugs - 50% Coinsurance", None, "Specialty Tier - $250 Copayment"]]
        cats, unmapped = rx_categories(tiers)
        self.assertEqual(unmapped, [])
        self.assertEqual(cats["preferredBrand"]["tier"], 3)
        self.assertEqual(cats["nonPreferred"]["term"]["rate"], 0.5)
        self.assertEqual(cats["generic"]["tier"], 1)  # usable tier preferred over Not applicable
        self.assertEqual(cats["specialty"]["term"]["amount"], 250.0)

    def test_preferred_generic_wins(self):
        cats, _ = rx_categories([parse_rx_tier("Preferred Generic - $5 Copayment"), parse_rx_tier("Generic - $15 Copayment")])
        self.assertEqual(cats["generic"]["term"]["amount"], 5.0)
        self.assertTrue(any("other tiers" in n for n in cats["generic"]["term"]["notes"]))

    def test_unknown_label_reported(self):
        _, unmapped = rx_categories([parse_rx_tier("Mystery Tier - $5 Copayment")])
        self.assertEqual(unmapped, ["Mystery Tier"])


class PatternTests(unittest.TestCase):
    def test_per_day_cap_word_orders(self):
        for details, cap in [
            ("$350 per day, up $1,050 maximum admission", 1050.0),
            ("per day, up to $875 maximum", 875.0),
            ("$100 Copay per day per admission to a maximum of $500 per admission", 500.0),
            ("$200 per day copayment up to a maximum of $1000 per admission", 1000.0),
            ("$250 per day; up to $750 per admission", 750.0),
        ]:
            t = parse_term("$100 Copayment", details)
            self.assertEqual((t["perDay"], t["capPerAdmission"], t["confidence"]), (True, cap, "high"), details)

    def test_pcp_specialist_only_when_amount_matches(self):
        self.assertEqual(parse_term("$20 Copayment", "$20 PCP/$35 Specialist cost share")["confidence"], "high")
        self.assertEqual(parse_term("25% Coinsurance", "$0 PCP Visit; $60 Specialist Visit")["confidence"], "low")
        self.assertEqual(parse_term("$50 Copayment", "$20 PCP/$35 Specialist cost share")["confidence"], "low")

    def test_extra_copay_text_stays_low(self):
        # An additional copay in the details must never be dropped as filler.
        t = parse_term("40% Coinsurance", "Plus $300 Copayment.")
        self.assertEqual((t["plusCopay"]["amount"], t["confidence"]), (300.0, "high"))
        self.assertEqual(parse_term("40% Coinsurance", "Plus $300 copayment and a separate facility fee")["confidence"], "low")
        self.assertEqual(parse_term("20% Coinsurance", "($10 copay for lab)")["confidence"], "low")

    def test_children_and_authorization_are_noted(self):
        t = parse_term("$25 Copayment", "per office visit (nothing for primary care office visits for children through age 17)")
        self.assertEqual(t["confidence"], "high")
        self.assertIn("children", t["notes"][0])
        self.assertEqual(parse_term("30% Coinsurance", "Prior authorization required.")["confidence"], "high")
        self.assertEqual(parse_term("10% Coinsurance", "subject to deductible")["deductible"], "applies")
        self.assertEqual(parse_term("10% Coinsurance", "not subject to the deductible")["deductible"], "waived")


class VisitRuleTests(unittest.TestCase):
    def test_nth_and_subsequent(self):
        t = parse_term("$10 Copayment", "30% of the Plan allowance, plus deductible, for the 11th and subsequent visits.")
        self.assertEqual((t["type"], t["amount"], t["deductible"], t["confidence"]), ("copay", 10.0, "unspecified", "high"))
        self.assertEqual(t["after"], {"units": 10, "term": {"type": "coinsurance", "rate": 0.3, "deductible": "applies"}})

    def test_n_for_free(self):
        t = parse_term("25% Coinsurance", "5 for Free; then 25% after in-network deductible")
        self.assertEqual(t["type"], "nothing")
        self.assertEqual(t["after"]["units"], 5)
        self.assertEqual(t["after"]["term"]["deductible"], "applies")

    def test_first_n_then(self):
        t = parse_term("$20 Copayment", "first four visits then 30% coinsurance")
        self.assertEqual((t["after"]["units"], t["after"]["term"]["rate"], t["confidence"]), (4, 0.3, "high"))
        t = parse_term("$50 Copayment", "first two visits, no deductible 30%coinsurance deductible applies thereafter")
        self.assertEqual((t["deductible"], t["after"]["units"], t["after"]["term"]["deductible"]), ("waived", 2, "applies"))

    def test_visit_limits(self):
        cases = [
            ("60 visits per person, per calendar year for physical or occupational therapy", 60, True, ["occupationalTherapy", "physicalTherapy"]),
            ("Up to a combined 60 visits per calendar year", 60, True, []),
            ("90 combined visits OT/PT/ST", 90, True, ["occupationalTherapy", "physicalTherapy", "speechTherapy"]),
            ("Limited to 20 visits per calendar year.", 20, False, []),
            ("24 visit limit", 24, False, []),
            ("12 visit maximum", 12, False, []),
            ("Up to 20 treatments per calendar year", 20, False, []),
            ("limited to 80 combined visits per year", 80, True, []),
            ("(Up to 30 visits combined, per calendar year)", 30, True, []),
        ]
        for details, units, combined, mentions in cases:
            t = parse_term("$30 Copayment", details)
            self.assertEqual(t.get("limit"), {"units": units, "combined": combined, "mentions": mentions}, details)
            self.assertEqual(t["confidence"], "high", details)

    def test_limits_not_enforced(self):
        for details in ["preauthorization required after 20 visits",
                        "Limited to 60 visits or two consecutive months, per condition",
                        "Up to 20 habilitative and up to 20 rehabilitative therapy visits per calendar year for each Physical, Occupational, and Speech therapy."]:
            self.assertNotIn("limit", parse_term("$30 Copayment", details), details)

    def test_per_day_for_n_days(self):
        t = parse_term("$250 Copayment", "$250/Day for up to 4 days")
        self.assertEqual((t["perDay"], t["capPerAdmission"], t["confidence"]), (True, 1000.0, "high"))
        t = parse_term("$175 Copayment", "$175/day copayup to 5 days")
        self.assertEqual((t["perDay"], t["capPerAdmission"]), (True, 875.0))
        # The day count is enforced by the cap, so no "limits are not enforced" note.
        self.assertEqual(t["notes"], [])

    def test_copay_plus_coinsurance(self):
        t = parse_term("20% Coinsurance", "($200 copay/day up to 5 days)")
        self.assertEqual(t["plusCopay"], {"amount": 200.0, "perDay": True, "capPerAdmission": 1000.0})
        self.assertEqual(t["confidence"], "high")

    def test_hospital_deductible(self):
        t = parse_term("20% Coinsurance", "$500 annual hospital deductible for inpatient & outpatient combined, then 20% coinsurance")
        self.assertEqual(t["sepDeductible"], {"amount": 500.0, "key": "hospital"})
        self.assertEqual(t["confidence"], "high")


def _override(**kw):
    o = {"planId": "P::high", "network": "in", "field": "Rx specialty",
         "expect": {"raw": "Specialty Tier - Not applicable", "details": ""},
         "term": {"type": "coinsurance", "rate": 0.3, "maxPerUnit": 160, "deductible": "waived"},
         "citation": {"document": "Brochure", "page": "82"}, "reviewed": "2026-12-03", "note": "Specialty is 30%, $160 max."}
    o.update(kw)
    return o


class OverrideTests(unittest.TestCase):
    def load(self, entries, year=2027, file_year=None):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, f"{file_year or year}.json"), "w") as f:
                json.dump({"planYear": year, "overrides": entries}, f)
            return ovr.load(d, file_year or year)

    def test_missing_file_means_no_overrides(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(ovr.load(d, 2027), ([], []))

    def test_valid_override_applies(self):
        entries, errors = self.load([_override()])
        self.assertEqual(errors, [])
        term = parse_term("Not applicable")
        term["raw"] = "Specialty Tier - Not applicable"
        errs = []
        out = ovr.apply(term, entries[0], errs)
        self.assertEqual(errs, [])
        self.assertEqual((out["type"], out["rate"], out["maxPerUnit"], out["deductible"], out["confidence"]),
                         ("coinsurance", 0.3, 160, "waived", "high"))
        self.assertEqual(out["override"]["citation"], "Brochure, page 82")
        self.assertIn("Corrected by manual review", out["notes"][0])

    def test_stale_override_is_an_error_and_not_applied(self):
        entries, _ = self.load([_override()])
        term = parse_term("$50 Copayment")
        errs = []
        out = ovr.apply(term, entries[0], errs)
        self.assertEqual(len(errs), 1)
        self.assertEqual(out["type"], "copay")

    def test_invalid_entries_rejected(self):
        bad = [
            _override(term={"type": "coinsurance", "rate": 30}),
            _override(planId="P::std", term={"type": "copay"}),
            _override(planId="P::x", term={"type": "copay", "amount": 5, "confidence": "high"}),
            _override(planId="P::y", citation={"document": "Brochure"}),
            _override(planId="P::z", reviewed="Dec 3"),
            _override(planId="P::w", network="both"),
        ]
        _, errors = self.load(bad)
        for i in range(1, len(bad) + 1):
            self.assertTrue(any(e.startswith(f"override #{i} ") for e in errors), (i, errors))
        _, errors = self.load([_override(term={"type": "copay", "amount": 10, "limit": {"units": 20, "group": None},
                                               "after": {"units": 10, "term": {"type": "coinsurance", "rate": 0.3, "deductible": "applies"}}})])
        self.assertEqual(errors, [])
        _, errors = self.load([_override(term={"type": "copay", "amount": 10, "limit": {"units": 0}}),
                               _override(planId="P::q", term={"type": "copay", "amount": 10, "after": {"units": 2, "term": {"type": "all"}}})])
        self.assertEqual(len(errors), 2, errors)
        _, errors = self.load([_override(), _override()])
        self.assertTrue(any("duplicate" in e for e in errors))
        _, errors = self.load([_override()], year=2027, file_year=2026)
        self.assertTrue(any("planYear must be 2026" in e for e in errors), errors)


class RangeTests(unittest.TestCase):
    def test_copay_range_uses_high_end_and_stays_low_confidence(self):
        t = parse_term("$35 Copayment", "Copays range from $0-$75 depending on the service. "
                       "Please see the FEHBP CareFirst BlueChoice Brochure for additional details.")
        self.assertEqual((t["type"], t["amount"], t["confidence"]), ("copay", 75.0, "low"))
        self.assertEqual(len(t["notes"]), 1, t["notes"])
        self.assertIn("high end", t["notes"][0])

    def test_mixed_range_keeps_main_value(self):
        t = parse_term("$0 Copayment", "Services range from $0 to 20%")
        self.assertEqual((t["type"], t["amount"], t["confidence"]), ("copay", 0.0, "low"))


class LabXrayTests(unittest.TestCase):
    """One workbook column covers lab tests and X-rays; the details may price them differently."""

    def shares(self, raw, details):
        r = split_lab_xray(raw, details)
        f = lambda t: (t["type"], t["amount"] if t["type"] == "copay" else t["rate"])
        return None if r is None else (f(r["labs"]), f(r["xray"]))

    def test_word_orders(self):
        for raw, details, want in [
            ("$10 Copayment", "$10 x-rays; $0 labs", (("nothing", None), ("copay", 10.0))),
            ("$20 Copayment", "$0 lab, $20 x-rays", (("nothing", None), ("copay", 20.0))),
            ("$10 Copayment", "$20 for X-rays", (("copay", 10.0), ("copay", 20.0))),
            ("$0 Copayment", "$40 per procedure for X-rays", (("copay", 0.0), ("copay", 40.0))),
            ("$25 Copayment", "$30 x-rays per department visit", (("copay", 25.0), ("copay", 30.0))),
            ("$10 Copayment", "ForXRays:Copayment $20", (("copay", 10.0), ("copay", 20.0))),
            ("$50 Copayment", "(Member pays nothing for lab)", (("nothing", None), ("copay", 50.0))),
            ("20% Coinsurance", "($10 copay for lab)", (("copay", 10.0), ("coinsurance", 0.2))),
            ("Member Pays Nothing", "$50 per visit for X-ray, ultrasound, EKG/EEG/echo", (("nothing", None), ("copay", 50.0))),
        ]:
            self.assertEqual(self.shares(raw, details), want, details)

    def test_split_terms_are_high_confidence(self):
        r = split_lab_xray("20% Coinsurance", "($10 copay for lab)")
        self.assertEqual((r["labs"]["confidence"], r["xray"]["confidence"]), ("high", "high"))
        self.assertEqual(r["labs"]["details"], "($10 copay for lab)")

    def test_deductible_stays_with_the_main_value_only(self):
        r = split_lab_xray("$35 Copayment", "per visit after the deductible. $0 routine blood tests and urinalysis")
        self.assertEqual(r["xray"]["deductible"], "applies")
        self.assertEqual((r["labs"]["type"], r["labs"]["deductible"]), ("nothing", "unspecified"))

    def test_one_cost_share_is_not_split(self):
        self.assertIsNone(split_lab_xray("$10 Copayment", "Prior authorization required"))
        self.assertIsNone(split_lab_xray("$10 Copayment", ""))

    def test_override_may_name_a_service(self):
        col = "Diagnostic Tests or Procedures (e.g., Blood Tests, X-rays, Urinalysis, Ultrasounds)"
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "2027.json"), "w") as f:
                json.dump({"planYear": 2027, "overrides": [
                    _override(field=col, service="labs"), _override(field=col, service="xray"),
                    _override(planId="P::a", field=col, service="imaging"), _override(planId="P::b", service="labs")]}, f)
            entries, errors = ovr.load(d, 2027)
        self.assertEqual(len(errors), 2, errors)
        self.assertTrue(all("service must be one of" in e for e in errors))
        self.assertIn(("P::high", "in", col, "xray"), ovr.index(entries[:2]))


class SimplificationTests(unittest.TestCase):
    def check(self, raw, details, note=None, confidence="high"):
        t = parse_term(raw, details)
        self.assertEqual(t["confidence"], confidence, (details, t["notes"]))
        if note:
            self.assertTrue(any(note in n for n in t["notes"]), (details, t["notes"]))
        return t

    def test_known_simplifications_carry_a_note(self):
        self.check("$15 Copayment", "$15 for x-rays; $0 for labs", "Lab tests and X-rays")
        self.check("$10 Copayment", "ForXRays:Copayment $20", "Lab tests and X-rays")
        self.check("$20 Copayment", "per office visit for individual therapy; $10 per office visit for group therapy", "Group visits")
        self.check("$30 Copayment", "$40 for a specialist, limited to 75 combined visits with occupational and speech therapies.",
                   "primary care and specialist")
        self.check("$30 Copayment", "$0 copay under age 18", "children")
        self.check("$25 Copayment", "No cost when related to an accidental injury care received w/in 72 hours.", "accidental injury")
        self.check("$75 Copayment", "in area / $100 out of area", "Out-of-area")
        self.check("$7.50 Copayment", "$0 copay for services rendered in SALUS facility.", "specific facilities")
        self.check("$350 Copayment", "per admission after deductible. Nothing for maternity care.", "Maternity stays")
        self.check("10% Coinsurance", "of our allowance. Nothing for breast pump, supplies, and UV light box.", "specific items")

    def test_lab_copay_next_to_coinsurance_stays_low(self):
        self.check("20% Coinsurance", "($10 copay for lab)", confidence="low")

    def test_wording_without_cost_effect(self):
        for raw, det in [
            ("$60 Copayment", "Prior authorization and/or quantity limits may apply. Your benefits/services may be denied."),
            ("$15 Copayment", "Through American Specialty Health Providers Only"),
            ("30% Coinsurance", "Based on semiprivate room rate; deductible applies; coinsurance applies to eligible charge"),
            ("$125 Copayment", "per procedure per body part"),
            ("Member Pays Nothing", "Other outpatient surgery costs is interpreted to mean any additional cost associated with "
                                    "professional or other services. Member pays nothing for these additional items."),
            ("$40 Copayment", "Specialist office visit. Same as any other covered condition"),
            ("$500 Copayment", "Copayment is waived if inpatient admission occurs."),
        ]:
            self.check(raw, det)

    def test_per_day_for_days_one_to_n(self):
        for det in ("Per day for days 1-6", "$250 per day, days 1-6. Prior authorization required."):
            t = self.check("$250 Copayment", det)
            self.assertEqual((t["perDay"], t["capPerAdmission"]), (True, 1500))

    def test_after_alone_and_typos_mean_deductible_applies(self):
        self.assertEqual(self.check("$10 Copayment", "after")["deductible"], "applies")
        self.assertEqual(self.check("$250", "after the deductilble.")["deductible"], "applies")
        self.assertEqual(self.check("Member Pays Nothing", "Plan deductible is waived.")["deductible"], "waived")


def _family(**kw):
    e = {"planId": "B6::hdhp", "network": "both", "limit": "deductible", "mode": "aggregate",
         "citation": {"document": "2027 Example brochure (RI 73-000)", "page": "27"}, "reviewed": "2026-12-03",
         "note": "There is no individual deductible with family coverage."}
    e.update(kw)
    return e


class FamilyLimitTests(unittest.TestCase):
    def load(self, entries):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "2027.json"), "w") as f:
                json.dump({"planYear": 2027, "overrides": [], "familyLimits": entries}, f)
            return ovr.load_family(d, 2027)

    def test_valid_entries(self):
        entries, errors = self.load([_family(), _family(planId="UX::basicoption", network="in", limit="oopMax",
                                                        mode="embedded", perPerson=6500)])
        self.assertEqual(errors, [])
        rule = ovr.family_rule(entries[1])
        self.assertEqual(rule["perPerson"], 6500)
        self.assertEqual(rule["citation"], "2027 Example brochure (RI 73-000), page 27")
        self.assertNotIn("perPerson", ovr.family_rule(entries[0]))

    def test_invalid_entries_are_rejected(self):
        bad = [
            _family(planId="A", mode="split"),
            _family(planId="B", limit="copay"),
            _family(planId="C", network="all"),
            _family(planId="D", perPerson=500),  # perPerson needs mode embedded
            _family(planId="E", mode="embedded", perPerson=-1),
            _family(planId="F", citation={"document": "x"}),
            _family(planId="G", extra=1),
            _family(planId="H", note=" "),
        ]
        _, errors = self.load(bad)
        for i in range(1, len(bad) + 1):
            self.assertTrue(any(e.startswith(f"family limit #{i} ") for e in errors), (i, errors))
        _, errors = self.load([_family(), _family(network="in")])
        self.assertTrue(any("duplicate" in e for e in errors), errors)


def _rx_mode(**kw):
    e = {"planId": "JK::highoption", "network": "in", "mode": "separate",
         "citation": {"document": "2027 Example brochure (RI 73-000)", "page": "24"}, "reviewed": "2026-12-04",
         "note": "Separately, your in-network prescription drug out-of-pocket maximum is $2,000."}
    e.update(kw)
    return e


class RxOopModeTests(unittest.TestCase):
    def load(self, entries):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "2027.json"), "w") as f:
                json.dump({"planYear": 2027, "overrides": [], "rxOopModes": entries}, f)
            return ovr.load_rx_oop_modes(d, 2027)

    def test_valid_entry(self):
        entries, errors = self.load([_rx_mode(), _rx_mode(planId="A8::standard", mode="combined")])
        self.assertEqual(errors, [])
        self.assertEqual(ovr.rx_oop_rule(entries[0])["citation"], "2027 Example brochure (RI 73-000), page 24")

    def test_invalid_entries_are_rejected(self):
        bad = [
            _rx_mode(planId="A", mode="embedded"),
            _rx_mode(planId="B", network="both"),
            _rx_mode(planId="C", citation={"document": "x"}),
            _rx_mode(planId="D", reviewed="Dec 4"),
            _rx_mode(planId="E", extra=1),
            _rx_mode(planId="F", note=" "),
        ]
        _, errors = self.load(bad)
        for i in range(1, len(bad) + 1):
            self.assertTrue(any(e.startswith(f"Rx OOP mode #{i} ") for e in errors), (i, errors))
        _, errors = self.load([_rx_mode(), _rx_mode(mode="combined")])
        self.assertTrue(any("duplicate" in e for e in errors), errors)


def _amount(**kw):
    e = {"planId": "UX::basicoption", "network": "in", "enrollmentType": "Self", "field": "oopMax",
         "expect": {"raw": "$6,000"}, "value": 6500,
         "citation": {"document": "2027 Example brochure (RI 73-000)", "page": "23"}, "reviewed": "2026-12-03",
         "note": "Basic Option Self Only maximum is $6,500."}
    e.update(kw)
    return e


class AmountCorrectionTests(unittest.TestCase):
    def load(self, entries):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "2027.json"), "w") as f:
                json.dump({"planYear": 2027, "overrides": [], "amounts": entries}, f)
            return ovr.load_amounts(d, 2027)

    def test_valid_correction_applies(self):
        entries, errors = self.load([_amount()])
        self.assertEqual(errors, [])
        errs = []
        out = ovr.apply_amount(parse_money_field("$6,000"), entries[0], errs)
        self.assertEqual(errs, [])
        self.assertEqual((out["value"], out["status"], out["raw"]), (6500, "amount", "$6,000"))
        self.assertEqual(out["override"]["citation"], "2027 Example brochure (RI 73-000), page 23")

    def test_stale_correction_is_an_error_and_not_applied(self):
        entries, _ = self.load([_amount()])
        errs = []
        fld = parse_money_field("$6,250")
        self.assertIs(ovr.apply_amount(fld, entries[0], errs), fld)
        self.assertTrue(errs and "no longer matches" in errs[0])

    def test_invalid_entries_are_rejected(self):
        bad = [
            _amount(planId="A", field="copay"),
            _amount(planId="B", enrollmentType="Family"),
            _amount(planId="C", network="both"),
            _amount(planId="D", value=-5),
            _amount(planId="E", expect={"raw": "$1", "details": ""}),
            _amount(planId="F", citation={"page": "1"}),
            _amount(planId="G", extra=True),
        ]
        _, errors = self.load(bad)
        for i in range(1, len(bad) + 1):
            self.assertTrue(any(e.startswith(f"amount #{i} ") for e in errors), (i, errors))
        _, errors = self.load([_amount(), _amount()])
        self.assertTrue(any("duplicate" in e for e in errors), errors)


if __name__ == "__main__":
    unittest.main()
