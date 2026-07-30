import json
import unittest
from pathlib import Path

from opportunity_data.models import ClaimSpec


REGRESSION_CONTRACT = (
    Path(__file__).parents[1]
    / "contracts"
    / "claim_compiler_ground_truth.json"
)
HOLDOUT_CONTRACT = (
    Path(__file__).parents[1]
    / "contracts"
    / "claim_compiler_holdout_v1.json"
)


class ClaimCompilerGroundTruthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.payload = json.loads(REGRESSION_CONTRACT.read_text())

    def test_visible_denominators_match_the_corpus(self) -> None:
        cases = self.payload["cases"]
        exact = [
            case for case in cases
            if case["expected"]["kind"] == "claim_spec"
        ]
        clarifications = [
            case for case in cases
            if case["expected"]["kind"] == "clarification"
        ]
        self.assertEqual(len(cases), 48)
        self.assertEqual(len(exact), 40)
        self.assertEqual(len(clarifications), 8)
        self.assertEqual(
            self.payload["summary"],
            {
                "totalCases": 48,
                "exactSpecCases": 40,
                "clarificationCases": 8,
            },
        )

    def test_every_exact_target_is_a_complete_claim_spec(self) -> None:
        for case in self.payload["cases"]:
            if case["expected"]["kind"] != "claim_spec":
                continue
            parsed = ClaimSpec.model_validate(
                case["expected"]["claimSpec"]
            )
            self.assertEqual(
                parsed.model_dump(mode="json"),
                case["expected"]["claimSpec"],
                case["id"],
            )

    def test_case_ids_and_inputs_are_reviewable(self) -> None:
        cases = self.payload["cases"]
        ids = [case["id"] for case in cases]
        self.assertEqual(len(ids), len(set(ids)))
        for case in cases:
            self.assertGreaterEqual(len(case["input_text"].strip()), 8)
            self.assertLessEqual(len(case["input_text"]), 500)

    def test_clarification_codes_are_bounded(self) -> None:
        allowed = {
            "missing_geography",
            "missing_outcome",
            "missing_population",
            "ambiguous_direction",
            "ambiguous_claim_type",
            "multiple_issues",
        }
        for case in self.payload["cases"]:
            if case["expected"]["kind"] == "clarification":
                self.assertIn(case["expected"]["reasonCode"], allowed)


class ClaimCompilerHoldoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.payload = json.loads(HOLDOUT_CONTRACT.read_text())

    def test_holdout_is_independently_versioned_and_sized(self) -> None:
        cases = self.payload["cases"]
        exact = [
            case for case in cases
            if case["expected"]["kind"] == "claim_spec"
        ]
        clarifications = [
            case for case in cases
            if case["expected"]["kind"] == "clarification"
        ]
        self.assertEqual(self.payload["holdoutVersion"], "1.0.0")
        self.assertEqual(self.payload["frozenPromptVersion"], "claim-compiler-v3")
        self.assertRegex(self.payload["frozenPromptCommit"], r"^[0-9a-f]{7,40}$")
        self.assertEqual(len(cases), 15)
        self.assertEqual(len(exact), 11)
        self.assertEqual(len(clarifications), 4)
        self.assertEqual(
            self.payload["summary"],
            {
                "totalCases": 15,
                "exactSpecCases": 11,
                "clarificationCases": 4,
            },
        )

    def test_holdout_targets_and_inputs_are_valid(self) -> None:
        regression = json.loads(REGRESSION_CONTRACT.read_text())
        regression_ids = {case["id"] for case in regression["cases"]}
        holdout_ids = [case["id"] for case in self.payload["cases"]]
        self.assertEqual(len(holdout_ids), len(set(holdout_ids)))
        self.assertTrue(regression_ids.isdisjoint(holdout_ids))
        for case in self.payload["cases"]:
            self.assertGreaterEqual(len(case["input_text"].strip()), 8)
            self.assertLessEqual(len(case["input_text"]), 500)
            if case["expected"]["kind"] != "claim_spec":
                continue
            parsed = ClaimSpec.model_validate(
                case["expected"]["claimSpec"]
            )
            self.assertEqual(
                parsed.model_dump(mode="json"),
                case["expected"]["claimSpec"],
                case["id"],
            )

    def test_holdout_clarification_codes_are_bounded(self) -> None:
        allowed = {
            "missing_geography",
            "missing_outcome",
            "missing_population",
            "ambiguous_direction",
            "ambiguous_claim_type",
            "multiple_issues",
        }
        for case in self.payload["cases"]:
            if case["expected"]["kind"] == "clarification":
                self.assertIn(case["expected"]["reasonCode"], allowed)


if __name__ == "__main__":
    unittest.main()
