from __future__ import annotations

import argparse
import json
from pathlib import Path

from .spatial_graph import build_spatial_freeze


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
    return root


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    if arguments.command != "graph":
        raise AssertionError(f"unhandled command: {arguments.command}")
    result = build_spatial_freeze(
        arguments.tracts,
        arguments.boundaries,
        arguments.preregistration,
        arguments.graph_output,
        arguments.fold_output,
    )
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
