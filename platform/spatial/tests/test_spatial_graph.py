from __future__ import annotations

import unittest

from shapely.geometry import box

from opportunity_data.spatial_graph import (
    connected_components,
    frozen_folds,
    rook_edges,
    validate_component_policy,
)


class SpatialGraphTests(unittest.TestCase):
    def test_rook_edges_exclude_point_only_contacts(self) -> None:
        geoids = ["a", "b", "c", "island"]
        geometries = [
            box(0, 0, 1, 1),
            box(1, 0, 2, 1),
            box(2, 1, 3, 2),
            box(10, 10, 11, 11),
        ]
        edges = rook_edges(geoids, geometries)
        self.assertEqual(edges, [("a", "b")])

    def test_components_include_islands(self) -> None:
        components = connected_components(
            ["a", "b", "c", "d"],
            [("a", "b"), ("b", "c")],
        )
        self.assertEqual(components, [["a", "b", "c"], ["d"]])

    def test_disconnected_graph_requires_explicit_policy(self) -> None:
        with self.assertRaisesRegex(ValueError, "no disconnected-component policy"):
            validate_component_policy([["a", "b"], ["c"]], {"graph": {}})

    def test_configured_component_policy_allows_disconnected_graph(self) -> None:
        validate_component_policy(
            [["a", "b"], ["c"]],
            {
                "graph": {
                    "primaryDisconnectedComponentPolicy": "component_scaled_icar"
                }
            },
        )

    def test_frozen_folds_are_deterministic_and_balanced(self) -> None:
        geoids = [f"{index:011d}" for index in range(23)]
        boundaries = {
            geoid: (box(index, index % 4, index + 1, index % 4 + 1), index, index % 4)
            for index, geoid in enumerate(geoids)
        }
        first = frozen_folds(geoids, boundaries, fold_count=5)
        second = frozen_folds(geoids, boundaries, fold_count=5)
        counts = [sum(fold == value for value in first.values()) for fold in range(1, 6)]
        self.assertEqual(first, second)
        self.assertLessEqual(max(counts) - min(counts), 1)


if __name__ == "__main__":
    unittest.main()
