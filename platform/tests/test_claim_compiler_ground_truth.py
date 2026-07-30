import json
import unittest
from pathlib import Path

from opportunity_data.models import ClaimSpec


CONTRACT = (
    Path(__file__).parents[1]
    / "contracts"
    / "claim_compiler_ground_truth.json"
)


class ClaimCompilerGroundTruthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.payload = json.loads(CONTRACT.read_text())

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


if __name__ == "__main__":
    unittest.main()
