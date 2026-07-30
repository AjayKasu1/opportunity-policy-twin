import unittest

from opportunity_data.claim_parity import run_claim_parity


class ClaimParityTests(unittest.TestCase):
    def test_shared_claim_contract_passes_in_python(self) -> None:
        result = run_claim_parity()
        self.assertEqual(result["cases"], 7)
        self.assertEqual(result["correct"], 7)
        self.assertEqual(result["correctness"], 1.0)

    def test_required_precision_example_is_exact(self) -> None:
        result = run_claim_parity()
        detail = next(
            item
            for item in result["details"]
            if item["name"]
            == "not-statistically-distinguishable-with-required-precision"
        )
        self.assertEqual(
            round(detail["requiredEffectiveCellCountMultiplier"], 2),
            38.42,
        )


if __name__ == "__main__":
    unittest.main()
