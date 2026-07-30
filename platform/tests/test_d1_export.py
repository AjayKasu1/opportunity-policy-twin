import sqlite3
import tempfile
import unittest
from pathlib import Path

from opportunity_data.d1_export import export_d1_sql
from opportunity_data.warehouse import build_warehouse


FIXTURE = Path(__file__).parent / "fixtures" / "tract_outcomes_fixture.csv"
MIGRATION = (
    Path(__file__).parents[1] / "d1" / "migrations" / "0001_gateway.sql"
)


class D1ExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.temporary = tempfile.TemporaryDirectory()
        cls.root = Path(cls.temporary.name)
        cls.database = cls.root / "fixture.duckdb"
        build_warehouse(
            FIXTURE,
            cls.database,
            cls.root / "parquet",
            cls.root / "variables.json",
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.temporary.cleanup()

    def test_export_contains_only_schema_accepted_safe_rows(self) -> None:
        output = self.root / "edge.sql"
        report = export_d1_sql(self.database, output)

        connection = sqlite3.connect(":memory:")
        try:
            connection.executescript(MIGRATION.read_text(encoding="utf-8"))
            connection.executescript(output.read_text(encoding="utf-8"))
            rows, minimum = connection.execute(
                "SELECT count(*), min(cell_count) FROM estimates"
            ).fetchone()
            variables = connection.execute(
                "SELECT count(*) FROM variables"
            ).fetchone()[0]
        finally:
            connection.close()

        self.assertEqual(rows, report["rows"])
        self.assertGreater(rows, 0)
        self.assertGreaterEqual(minimum, 50)
        self.assertGreater(report["excludedSubthresholdRows"], 0)
        self.assertEqual(variables, report["variables"])

    def test_export_is_byte_deterministic(self) -> None:
        first = self.root / "first.sql"
        second = self.root / "second.sql"
        first_report = export_d1_sql(self.database, first)
        second_report = export_d1_sql(self.database, second)

        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertEqual(
            first_report["artifactSha256"],
            second_report["artifactSha256"],
        )


if __name__ == "__main__":
    unittest.main()
