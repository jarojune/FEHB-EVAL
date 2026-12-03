"""Unit tests for the benefit parser. Run: python3 -m unittest discover -s tests"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
from benefit_parser import parse_money_field, parse_rx_tier, parse_term, rx_categories  # noqa: E402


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
        t = parse_term("$10 Copayment", "30% of the Plan allowance, plus deductible, for the 11th and subsequent visits.")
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


if __name__ == "__main__":
    unittest.main()
