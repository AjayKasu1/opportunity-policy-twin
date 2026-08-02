from __future__ import annotations

import argparse
import json
from pathlib import Path

from .spatial_artifact import build_spatial_artifact
from .spatial_graph import build_spatial_freeze, export_inla_inputs


def _path(value: str) -> Path:
    return Path(value).expanduser().resolve()


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="opportunity-spatial")
    commands = root.add_subparsers(dest="command", required=True)
    graph = commands.add_parser("graph")
    graph.add_argument("--tracts", type=_path, required=True)
    graph.add_argument("--boundaries", type=_path, required=True)
    graph.add_argument("--preregistration", type=_path, required=True)
    graph.add_argument("--graph-output", type=_path, required=True)
    graph.add_argument("--fold-output", type=_path, required=True)

    export = commands.add_parser("inla-export")
    export.add_argument("--database", type=_path, required=True)
    export.add_argument("--graph", type=_path, required=True)
    export.add_argument("--folds", type=_path, required=True)
    export.add_argument("--data-output", type=_path, required=True)
    export.add_argument("--graph-output", type=_path, required=True)
    export.add_argument("--manifest-output", type=_path, required=True)

    artifact = commands.add_parser("artifact")
    artifact.add_argument("--run-dir", type=_path, required=True)
    artifact.add_argument("--preregistration", type=_path, required=True)
    artifact.add_argument("--graph", type=_path, required=True)
    artifact.add_argument("--input-manifest", type=_path, required=True)
    artifact.add_argument("--output", type=_path, required=True)
    return root


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    if arguments.command == "graph":
        result = build_spatial_freeze(
            arguments.tracts,
            arguments.boundaries,
            arguments.preregistration,
            arguments.graph_output,
            arguments.fold_output,
        )
    elif arguments.command == "inla-export":
        result = export_inla_inputs(
            arguments.database,
            arguments.graph,
            arguments.folds,
            arguments.data_output,
            arguments.graph_output,
            arguments.manifest_output,
        )
    elif arguments.command == "artifact":
        result = build_spatial_artifact(
            arguments.run_dir,
            arguments.preregistration,
            arguments.graph,
            arguments.input_manifest,
            arguments.output,
        )
    else:
        raise AssertionError(f"unhandled command: {arguments.command}")
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
