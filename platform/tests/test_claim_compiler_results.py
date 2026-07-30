import json
import unittest
from pathlib import Path


ROOT = Path(__file__).parents[1]
CONTRACTS = ROOT / "contracts"
EVALS = ROOT / "evals"


def load(path: Path) -> dict:
    return json.loads(path.read_text())


class ClaimCompilerResultTests(unittest.TestCase):
    def assert_result_matches_fixture(
        self,
        result_name: str,
        fixture_name: str,
        version_field: str,
        expected_version: str,
        expected_role: str,
    ) -> None:
        result = load(EVALS / result_name)
        fixture = load(CONTRACTS / fixture_name)
        self.assertEqual(result["status"], "measured")
        self.assertEqual(result["evaluationRole"], expected_role)
        self.assertEqual(result[version_field], expected_version)
        self.assertEqual(result["promptVersion"], "claim-compiler-v3")
        self.assertEqual(
            result["requestedModelId"],
            "openai/gpt-oss-120b",
        )
        self.assertEqual(
            result["observedModelIds"],
            ["openai/gpt-oss-120b"],
        )

        cases = result["cases"]
        fixture_cases = fixture["cases"]
        self.assertEqual(len(cases), len(fixture_cases))
        self.assertEqual(
            [case["id"] for case in cases],
            [case["id"] for case in fixture_cases],
        )
        for actual, expected in zip(cases, fixture_cases, strict=True):
            self.assertEqual(actual["inputText"], expected["input_text"])
            self.assertEqual(actual["expectedKind"], expected["expected"]["kind"])
            if expected["expected"]["kind"] == "claim_spec":
                self.assertEqual(
                    actual["expectedClaimSpec"],
                    expected["expected"]["claimSpec"],
                )
            else:
                self.assertEqual(
                    actual["expectedReasonCode"],
                    expected["expected"]["reasonCode"],
                )

        exact = [
            case for case in cases
            if case["expectedKind"] == "claim_spec"
        ]
        exact_correct = sum(case["exactSpecMatch"] is True for case in exact)
        clarifications = sum(
            case["status"] == "needs_clarification" for case in cases
        )
        expected_clarifications = [
            case for case in cases
            if case["clarificationExpected"]
        ]
        reason_correct = sum(
            case["clarificationReasonMatch"] is True
            for case in expected_clarifications
        )
        compiled = sum(case["status"] == "compiled" for case in exact)

        self.assertEqual(
            result["translationAccuracy"]["correct"],
            exact_correct,
        )
        self.assertEqual(
            result["translationAccuracy"]["denominator"],
            len(exact),
        )
        self.assertEqual(
            result["clarificationRate"]["clarifications"],
            clarifications,
        )
        self.assertEqual(
            result["clarificationRate"]["denominator"],
            len(cases),
        )
        self.assertEqual(
            result["expectedClarificationReasonAccuracy"]["correct"],
            reason_correct,
        )
        self.assertEqual(
            result["expectedClarificationReasonAccuracy"]["denominator"],
            len(expected_clarifications),
        )
        self.assertEqual(result["compileCoverage"]["compiled"], compiled)
        self.assertEqual(
            result["compileCoverage"]["denominator"],
            len(exact),
        )

    def test_tuned_regression_result_is_recomputed_from_all_cases(self) -> None:
        self.assert_result_matches_fixture(
            "claim_compiler_results.json",
            "claim_compiler_ground_truth.json",
            "corpusVersion",
            "3.0.0",
            "tuned_regression",
        )
        result = load(EVALS / "claim_compiler_results.json")
        self.assertEqual(result["translationAccuracy"]["correct"], 35)
        self.assertEqual(result["translationAccuracy"]["denominator"], 40)
        self.assertFalse(result["usage"]["measuredForAllCases"])

    def test_holdout_result_is_recomputed_from_all_cases(self) -> None:
        self.assert_result_matches_fixture(
            "claim_compiler_holdout_results.json",
            "claim_compiler_holdout_v1.json",
            "holdoutVersion",
            "1.0.0",
            "held_out",
        )
        result = load(EVALS / "claim_compiler_holdout_results.json")
        self.assertEqual(result["frozenPromptCommit"], "865b677")
        self.assertEqual(result["translationAccuracy"]["correct"], 8)
        self.assertEqual(result["translationAccuracy"]["denominator"], 11)
        self.assertEqual(
            result["expectedClarificationReasonAccuracy"]["correct"],
            4,
        )
        self.assertEqual(
            result["expectedClarificationReasonAccuracy"]["denominator"],
            4,
        )
        self.assertTrue(result["usage"]["measuredForAllCases"])

    def test_pre_tuning_baseline_is_preserved_separately(self) -> None:
        payload = load(EVALS / "claim_compiler_baselines.json")
        baseline = payload["baselines"][0]
        self.assertEqual(baseline["commit"], "28f465f")
        self.assertEqual(baseline["promptVersion"], "claim-compiler-v2")
        self.assertEqual(baseline["corpusVersion"], "2.0.0")
        self.assertEqual(baseline["translationAccuracy"]["correct"], 37)
        self.assertEqual(baseline["translationAccuracy"]["denominator"], 40)


if __name__ == "__main__":
    unittest.main()
