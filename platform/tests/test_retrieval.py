import json
import tempfile
import unittest
from pathlib import Path

from opportunity_data.registry import build_registry, estimate_specs
from opportunity_data.retrieval import HybridRetriever, documents_from_registry


FIXTURE = Path(__file__).parent / "fixtures" / "tract_outcomes_fixture.csv"


class RetrievalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        registry = build_registry(
            FIXTURE,
            source_name="fixture",
            source_url="https://example.test/fixture.csv",
            vintage="fixture",
        )
        cls.retriever = HybridRetriever(
            documents_from_registry(estimate_specs(registry))
        )

    def test_semantic_variable_discovery(self) -> None:
        results = self.retriever.search(
            "incarceration rates for Black men who grew up poor",
            limit=3,
        )
        self.assertEqual(results[0]["documentId"], "jail_black_male_p25")

    def test_dense_index_is_rebuildable_parquet(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "metadata_vectors.parquet"
            self.retriever.export_dense_index(output)
            self.assertTrue(output.exists())
            self.assertGreater(output.stat().st_size, 0)


if __name__ == "__main__":
    unittest.main()
