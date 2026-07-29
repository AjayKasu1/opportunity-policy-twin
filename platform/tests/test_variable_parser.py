import unittest

from opportunity_data.variable_parser import parse_variable


class VariableParserTests(unittest.TestCase):
    def test_parses_change_estimate(self) -> None:
        parsed = parse_variable("change_kfr_black_male_p25_se")
        self.assertEqual(parsed.outcome, "kfr")
        self.assertEqual(parsed.race, "black")
        self.assertEqual(parsed.sex, "male")
        self.assertEqual(parsed.parent_percentile, 25)
        self.assertEqual(parsed.transform, "change")
        self.assertEqual(parsed.statistic, "standard_error")

    def test_parses_cohort_estimate(self) -> None:
        parsed = parse_variable("kfr_hisp_female_p25_1992")
        self.assertEqual(parsed.cohort, "1992")
        self.assertEqual(parsed.kind, "estimate")

    def test_parses_cell_count(self) -> None:
        parsed = parse_variable("black_male_count")
        self.assertEqual(parsed.kind, "cell_count")
        self.assertEqual(parsed.race, "black")
        self.assertEqual(parsed.sex, "male")

    def test_unknowns_are_explicit(self) -> None:
        parsed = parse_variable("mystery_column")
        self.assertEqual(parsed.kind, "unknown")


if __name__ == "__main__":
    unittest.main()
