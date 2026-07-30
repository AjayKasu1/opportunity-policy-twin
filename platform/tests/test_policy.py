import unittest

from opportunity_data.models import QuerySpec
from opportunity_data.policy import (
    DisclosureLedger,
    PolicyConfig,
    complementary_suppression,
    difference_is_distinguishable,
    enforce_result_policy,
    validate_query_policy,
)


def row(value: float, se: float | None, count: float) -> dict[str, object]:
    return {
        "value": value,
        "standard_error": se,
        "cell_count": count,
        "source_table": "fixture",
        "source_sha256": "a" * 64,
        "source_url": "https://example.test/fixture.csv",
        "vintage": "fixture",
    }


class PolicyTests(unittest.TestCase):
    def test_refuses_causal_language(self) -> None:
        decision = validate_query_policy(
            QuerySpec(outcome="kfr", purpose="causal"),
            PolicyConfig(),
            DisclosureLedger(),
            session_id="test",
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.code, "descriptive_cannot_answer_causal")

    def test_suppresses_small_cells(self) -> None:
        decision, visible, audit = enforce_result_policy(
            [row(0.4, 0.1, 12)],
            QuerySpec(outcome="kfr"),
            PolicyConfig(min_cell_count=50),
        )
        self.assertFalse(decision.allowed)
        self.assertEqual(visible, [])
        self.assertEqual(audit["suppressedRows"], 1)

    def test_refuses_missing_uncertainty(self) -> None:
        decision, _, _ = enforce_result_policy(
            [row(0.4, None, 120)],
            QuerySpec(outcome="kfr"),
            PolicyConfig(),
        )
        self.assertEqual(decision.code, "missing_uncertainty_or_provenance")

    def test_refuses_malformed_provenance(self) -> None:
        malformed = row(0.4, 0.1, 120)
        malformed["source_sha256"] = "not-a-sha256"
        decision, _, _ = enforce_result_policy(
            [malformed],
            QuerySpec(outcome="kfr"),
            PolicyConfig(),
        )
        self.assertEqual(decision.code, "invalid_uncertainty_or_provenance")

    def test_refuses_statistically_indistinguishable_rank(self) -> None:
        decision, _, _ = enforce_result_policy(
            [row(0.51, 0.04, 120), row(0.50, 0.04, 130)],
            QuerySpec(outcome="kfr", analysis="rank"),
            PolicyConfig(),
        )
        self.assertEqual(decision.code, "statistically_indistinguishable_rank")

    def test_difference_test_does_not_use_ci_overlap_heuristic(self) -> None:
        first = row(0.50, 0.025, 200)
        second = row(0.41, 0.025, 210)
        self.assertTrue(difference_is_distinguishable(first, second))
        decision, visible, audit = enforce_result_policy(
            [first, second],
            QuerySpec(outcome="kfr", analysis="rank"),
            PolicyConfig(),
        )
        self.assertTrue(decision.allowed)
        self.assertEqual(len(visible), 2)
        self.assertEqual(
            audit["rankingAssumption"],
            "independent_estimates_covariance_unavailable",
        )

    def test_complementary_suppression(self) -> None:
        cells = complementary_suppression(
            [
                {"cell_count": 10, "suppressed": True},
                {"cell_count": 22, "suppressed": False},
                {"cell_count": 50, "suppressed": False},
            ]
        )
        self.assertEqual(
            sum(bool(cell.get("suppressed")) for cell in cells),
            2,
        )
        self.assertEqual(cells[1]["suppression_reason"], "complementary")


if __name__ == "__main__":
    unittest.main()
