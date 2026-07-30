import json
import tempfile
import unittest
from pathlib import Path

import duckdb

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
        self.assertRegex(result["queryDigest"], r"^[0-9a-f]{64}$")
        self.assertNotIn("querySignature", result)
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

    def test_safe_view_enforces_default_cell_threshold(self) -> None:
        connection = duckdb.connect(str(self.database), read_only=True)
        try:
            source_small_cells = connection.execute(
                "SELECT count(*) FROM estimates WHERE cell_count < 50"
            ).fetchone()[0]
            safe_small_cells = connection.execute(
                "SELECT count(*) FROM safe_estimates WHERE cell_count < 50"
            ).fetchone()[0]
        finally:
            connection.close()
        self.assertGreater(source_small_cells, 0)
        self.assertEqual(safe_small_cells, 0)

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
