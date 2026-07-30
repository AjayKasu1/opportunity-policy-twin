import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError

from opportunity_data.claim import ClaimEngine
from opportunity_data.models import ClaimSpec
from opportunity_data.warehouse import build_warehouse


FIXTURE = Path(__file__).parent / "fixtures" / "tract_outcomes_fixture.csv"


def claim_spec(**overrides: object) -> ClaimSpec:
    payload: dict[str, object] = {
        "claim_type": "descriptive_comparison",
        "direction": "greater_than",
        "left": {
            "geo_id": "25017353101",
            "outcome": "kfr",
            "race": "pooled",
            "sex": "pooled",
            "parent_percentile": 25,
        },
        "right": {
            "geo_id": "25025010101",
            "outcome": "kfr",
            "race": "pooled",
            "sex": "pooled",
            "parent_percentile": 25,
        },
    }
    payload.update(overrides)
    return ClaimSpec.model_validate(payload)


class ClaimEngineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.temporary = tempfile.TemporaryDirectory()
        root = Path(cls.temporary.name)
        cls.database = root / "fixture.duckdb"
        build_warehouse(
            FIXTURE,
            cls.database,
            root / "parquet",
            root / "variables.json",
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.temporary.cleanup()

    def test_raw_estimates_drive_the_difference_test(self) -> None:
        result = ClaimEngine(self.database).execute(
            claim_spec(),
            session_id="raw-test",
        )
        self.assertEqual(result["status"], "audited")
        self.assertEqual(
            result["verdict"]["code"],
            "NOT_STATISTICALLY_DISTINGUISHABLE",
        )
        self.assertAlmostEqual(
            result["statistics"]["differenceLeftMinusRight"],
            0.024,
        )
        self.assertEqual(
            result["methodology"]["estimateBasis"],
            "raw_published_estimates",
        )
        self.assertFalse(result["methodology"]["shrinkageUsed"])

    def test_causal_claim_stops_without_evidence(self) -> None:
        result = ClaimEngine(self.database).execute(
            claim_spec(claim_type="causal_effect"),
            session_id="causal-test",
        )
        self.assertEqual(result["status"], "refused")
        self.assertEqual(
            result["verdict"]["code"],
            "NOT_IDENTIFIABLE_FROM_DESCRIPTIVE_DATA",
        )
        self.assertIsNone(result["evidence"])

    def test_incompatible_population_stops_without_evidence(self) -> None:
        spec = claim_spec()
        right = spec.right.model_copy(update={"race": "black"})
        result = ClaimEngine(self.database).execute(
            spec.model_copy(update={"right": right}),
            session_id="population-test",
        )
        self.assertEqual(result["status"], "refused")
        self.assertEqual(
            result["verdict"]["code"],
            "INCOMPATIBLE_POPULATIONS",
        )
        self.assertEqual(
            result["verdict"]["mismatchedDimensions"],
            ["race"],
        )

    def test_same_geography_is_not_a_valid_claim(self) -> None:
        spec = claim_spec()
        with self.assertRaises(ValidationError):
            ClaimSpec.model_validate(
                {
                    **spec.model_dump(mode="json"),
                    "right": {
                        **spec.right.model_dump(mode="json"),
                        "geo_id": spec.left.geo_id,
                    },
                }
            )


if __name__ == "__main__":
    unittest.main()
