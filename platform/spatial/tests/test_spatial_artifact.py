from __future__ import annotations

import base64
import json
import math
import unittest
from pathlib import Path

from opportunity_data.spatial_graph import object_digest


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
ARTIFACT_PATH = REPOSITORY_ROOT / "public/data/ma_spatial_posterior.json"
PREREGISTRATION_PATH = REPOSITORY_ROOT / "platform/spatial/preregistration.json"
GRAPH_PATH = REPOSITORY_ROOT / "platform/spatial/adjacency.json"


class SpatialArtifactTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.artifact = json.loads(ARTIFACT_PATH.read_text(encoding="utf-8"))

    def test_digest_recomputes_from_the_committed_artifact(self) -> None:
        unsigned = dict(self.artifact)
        expected = unsigned.pop("spatialModelDigest")
        self.assertEqual(object_digest(unsigned), expected)

    def test_artifact_matches_frozen_graph_and_preregistration(self) -> None:
        preregistration = json.loads(
            PREREGISTRATION_PATH.read_text(encoding="utf-8")
        )
        graph = json.loads(GRAPH_PATH.read_text(encoding="utf-8"))
        self.assertEqual(
            self.artifact["provenance"]["preregistrationDigest"],
            object_digest(preregistration),
        )
        self.assertEqual(
            self.artifact["provenance"]["graphDigest"], graph["graphDigest"]
        )
        self.assertEqual(self.artifact["graph"]["nodeCount"], 1_448)
        self.assertEqual(self.artifact["graph"]["edgeCount"], 3_922)
        self.assertEqual(self.artifact["graph"]["componentSizes"], [1_439, 5, 4])
        self.assertEqual(
            self.artifact["graph"]["disconnectedComponentPolicy"],
            "component_scaled_icar",
        )

    def test_joint_display_draw_payload_has_the_declared_shape(self) -> None:
        samples = self.artifact["posteriorSamples"]
        decoded = base64.b64decode(samples["base64"], validate=True)
        self.assertEqual(samples["drawCount"], 512)
        self.assertEqual(samples["tractCount"], 1_448)
        self.assertEqual(len(samples["tractOrder"]), 1_448)
        self.assertEqual(len(decoded), 512 * 1_448 * 2)
        self.assertIn("do not use", samples["warning"].lower())

    def test_all_tract_summaries_are_finite_and_well_ordered(self) -> None:
        tracts = self.artifact["tracts"]
        self.assertEqual(len(tracts), 1_448)
        self.assertEqual(len({tract["geoId"] for tract in tracts}), 1_448)
        for tract in tracts:
            numeric = [
                tract["rawValue"],
                tract["rawStandardError"],
                tract["rawRank"],
                tract["posteriorMean"],
                tract["posteriorStandardDeviation"],
                *tract["posteriorInterval95"],
                tract["posteriorRankMedian"],
                *tract["posteriorRankInterval95"],
                tract["probabilityTop10Percent"],
            ]
            self.assertTrue(all(math.isfinite(value) for value in numeric))
            self.assertLessEqual(
                tract["posteriorInterval95"][0],
                tract["posteriorMean"],
            )
            self.assertLessEqual(
                tract["posteriorMean"],
                tract["posteriorInterval95"][1],
            )
            self.assertLessEqual(
                tract["posteriorRankInterval95"][0],
                tract["posteriorRankMedian"],
            )
            self.assertLessEqual(
                tract["posteriorRankMedian"],
                tract["posteriorRankInterval95"][1],
            )
            self.assertGreaterEqual(tract["posteriorRankInterval95"][0], 1)
            self.assertLessEqual(tract["posteriorRankInterval95"][1], 1_448)
            self.assertGreaterEqual(tract["probabilityTop10Percent"], 0)
            self.assertLessEqual(tract["probabilityTop10Percent"], 1)

    def test_validation_headline_is_derived_from_all_frozen_folds(self) -> None:
        validation = self.artifact["validation"]
        folds = validation["foldMetrics"]
        observations = sum(fold["heldout_count"] for fold in folds)

        def weighted_rmse(key: str) -> float:
            return math.sqrt(
                sum(fold["heldout_count"] * fold[key] ** 2 for fold in folds)
                / observations
            )

        def weighted_mean(key: str) -> float:
            return (
                sum(fold["heldout_count"] * fold[key] for fold in folds)
                / observations
            )

        self.assertEqual(len(folds), 10)
        self.assertEqual(observations, 1_448)
        self.assertAlmostEqual(
            weighted_rmse("spatial_rmse"), validation["spatial"]["rmse"]
        )
        self.assertAlmostEqual(
            weighted_rmse("baseline_rmse"),
            validation["independentEmpiricalBayes"]["rmse"],
        )
        self.assertAlmostEqual(
            weighted_mean("spatial_coverage_95"),
            validation["spatial"]["empirical95Coverage"],
        )
        self.assertAlmostEqual(
            weighted_mean("baseline_coverage_95"),
            validation["independentEmpiricalBayes"]["empirical95Coverage"],
        )
        fold_difference_mean = sum(
            fold["rmse_difference"] for fold in folds
        ) / len(folds)
        self.assertAlmostEqual(
            fold_difference_mean,
            validation["foldLevelRmseDifference"]["mean"],
        )
        self.assertLess(validation["spatial"]["rmse"], validation["independentEmpiricalBayes"]["rmse"])
        self.assertGreater(
            validation["foldLevelRmseDifference"]["interval95"][1], 0
        )
        self.assertEqual(
            validation["result"], "NO_DETECTED_RMSE_IMPROVEMENT"
        )

    def test_diagnostics_and_measurement_boundary_stay_explicit(self) -> None:
        diagnostics = self.artifact["diagnostics"]
        boundary = self.artifact["measurementBoundary"]
        self.assertEqual(diagnostics["finiteMarginalCount"], 1_448)
        self.assertEqual(diagnostics["expectedMarginalCount"], 1_448)
        self.assertTrue(diagnostics["deterministicReplay"]["passed"])
        self.assertLessEqual(
            diagnostics["deterministicReplay"][
                "maximumAbsolutePosteriorMeanDifference"
            ],
            diagnostics["deterministicReplay"]["tolerance"],
        )
        self.assertIn("raw published comparison", boundary["primary"])
        self.assertIn("model-dependent", boundary["secondary"])
        self.assertIn("may not be collapsed", boundary["prohibited"])


if __name__ == "__main__":
    unittest.main()
