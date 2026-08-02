from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from opportunity_data.spatial_model import (
    _component_scaling,
    load_spatial_inputs,
)
from opportunity_data.spatial_graph import object_digest


class SpatialModelTests(unittest.TestCase):
    def test_component_scaling_is_positive(self) -> None:
        scaling = _component_scaling(3, [(0, 1), (1, 2)])
        self.assertTrue(np.isfinite(scaling))
        self.assertGreater(scaling, 0)

    def test_loader_rejects_graph_digest_drift(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tracts_path = root / "tracts.json"
            graph_path = root / "graph.json"
            preregistration_path = root / "preregistration.json"
            tracts_path.write_text(
                json.dumps(
                    {
                        "tracts": [
                            {"id": "25001000100", "mobilityRaw": 40, "mobilitySe": 2},
                            {"id": "25001000200", "mobilityRaw": 45, "mobilitySe": 2},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            preregistration_path.write_text(
                json.dumps({"status": "FROZEN_BEFORE_FIRST_FIT"}),
                encoding="utf-8",
            )
            graph = {
                "preregistrationDigest": "wrong",
                "nodes": [
                    {"geoId": "25001000100"},
                    {"geoId": "25001000200"},
                ],
                "edges": [["25001000100", "25001000200"]],
                "components": [
                    {
                        "geoids": ["25001000100", "25001000200"],
                    }
                ],
            }
            graph["graphDigest"] = object_digest(graph)
            graph_path.write_text(json.dumps(graph), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "preregistration"):
                load_spatial_inputs(tracts_path, graph_path, preregistration_path)


if __name__ == "__main__":
    unittest.main()
