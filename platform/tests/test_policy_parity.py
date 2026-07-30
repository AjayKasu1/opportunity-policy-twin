import unittest

from opportunity_data.parity import refusal_metrics, run_policy_parity


class PolicyParityTests(unittest.TestCase):
    def test_shared_contract_passes_in_python(self) -> None:
        result = run_policy_parity()
        self.assertEqual(result["cases"], 22)
        self.assertEqual(result["correct"], 22)
        self.assertEqual(result["correctness"], 1.0)

    def test_original_refusal_denominator_remains_visible(self) -> None:
        result = refusal_metrics(run_policy_parity())
        self.assertEqual(result["cases"], 21)
        self.assertEqual(result["correct"], 21)
        self.assertEqual(result["refusalCorrectness"], 1.0)


if __name__ == "__main__":
    unittest.main()
