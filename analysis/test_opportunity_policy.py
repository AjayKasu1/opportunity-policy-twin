from __future__ import annotations

import unittest

from opportunity_policy import (
    PlanningAssumptions,
    allocate_budget,
    empirical_bayes_normal_means,
    laplace_release_width,
    percentile_ranks,
    weighted_priority,
)


class OpportunityPolicyTests(unittest.TestCase):
    def test_cmto_benchmark_is_explicit_difference(self) -> None:
        self.assertAlmostEqual(PlanningAssumptions().cmto_intent_to_treat, 0.38)

    def test_allocation_keeps_outcomes_separate(self) -> None:
        result = allocate_budget(10_000_000, 0.6)
        self.assertEqual(result.households_served, 1_500)
        self.assertEqual(result.additional_opportunity_moves, 570)
        self.assertEqual(result.place_seeds, 2)

    def test_privacy_width_contracts_with_sample_size(self) -> None:
        self.assertGreater(
            laplace_release_width(sample_size=100, epsilon=1),
            laplace_release_width(sample_size=1_000, epsilon=1),
        )

    def test_priority_is_normalized(self) -> None:
        features = {
            "mobility_need": 1,
            "poverty": 1,
            "child_reach": 1,
            "precision": 1,
        }
        self.assertEqual(weighted_priority(features, features), 100)

    def test_percentiles_are_deterministic(self) -> None:
        self.assertEqual(percentile_ranks([30, 10, 20]), [1, 0, 0.5])

    def test_percentiles_average_ties(self) -> None:
        self.assertEqual(percentile_ranks([30, 10, 20, 10]), [1, 1 / 6, 2 / 3, 1 / 6])

    def test_empirical_bayes_shrinks_noisy_estimates_more(self) -> None:
        result = empirical_bayes_normal_means(
            estimates=[30, 45, 60],
            standard_errors=[1, 2, 10],
        )
        clean_move = abs(result.estimates[0] - 30)
        noisy_move = abs(result.estimates[2] - 60)
        self.assertGreater(noisy_move, clean_move)
        self.assertLess(result.reliabilities[2], result.reliabilities[0])


if __name__ == "__main__":
    unittest.main()
