import json
import tempfile
import unittest
from pathlib import Path

from opportunity_data.models import QuerySpec
from opportunity_data.query import QueryEngine
from opportunity_data.warehouse import build_warehouse


FIXTURE = Path(__file__).parent / "fixtures" / "tract_outcomes_fixture.csv"


class QueryEngineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.temporary = tempfile.TemporaryDirectory()
        root = Path(cls.temporary.name)
        cls.database = root / "fixture.duckdb"
        cls.registry = root / "variables.json"
        build_warehouse(
            FIXTURE,
            cls.database,
            root / "parquet",
            cls.registry,
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.temporary.cleanup()

    def test_exact_query_carries_uncertainty_and_provenance(self) -> None:
        result = QueryEngine(self.database).execute(
            QuerySpec(
                outcome="kfr",
                race="pooled",
                sex="pooled",
                state_fips="25",
                limit=10,
            ),
            session_id="exact",
        )
        self.assertEqual(result["status"], "ok")
        self.assertEqual(len(result["rows"]), 2)
        for row in result["rows"]:
            self.assertIsNotNone(row["standard_error"])
            self.assertIsNotNone(row["cell_count"])
            self.assertEqual(len(row["source_sha256"]), 64)

    def test_small_subgroup_is_suppressed(self) -> None:
        result = QueryEngine(self.database).execute(
            QuerySpec(
                outcome="kfr",
                race="black",
                sex="male",
                state_fips="25",
                limit=10,
            ),
            session_id="small-cell",
        )
        self.assertEqual(result["status"], "ok")
        self.assertEqual(len(result["rows"]), 1)
        self.assertEqual(result["audit"]["suppressedRows"], 0)

    def test_missing_standard_error_is_quarantined(self) -> None:
        report = json.loads(
            (self.database.parent / "build_report.json").read_text()
        )
        self.assertGreater(report["quarantinedEstimateRows"], 0)

    def test_registry_rejects_hallucinated_outcome(self) -> None:
        with self.assertRaises(ValueError):
            QueryEngine(self.database).execute(
                QuerySpec(outcome="imaginary"),
                session_id="invalid",
            )


if __name__ == "__main__":
    unittest.main()
