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

    fit = commands.add_parser("fit")
    fit.add_argument("--tracts", type=_path, required=True)
    fit.add_argument("--graph", type=_path, required=True)
    fit.add_argument("--preregistration", type=_path, required=True)
    fit.add_argument("--trace-output", type=_path, required=True)
    fit.add_argument("--public-output", type=_path, required=True)
    fit.add_argument("--draws", type=int)
    fit.add_argument("--tune", type=int)
    fit.add_argument("--chains", type=int)
    fit.add_argument("--cores", type=int)
    fit.add_argument("--target-accept", type=float)
    fit.add_argument("--random-seed", type=int)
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
    elif arguments.command == "fit":
        from .spatial_model import fit_spatial_model, load_spatial_inputs

        preregistration = json.loads(
            arguments.preregistration.read_text(encoding="utf-8")
        )
        sampling = preregistration["models"]["spatial"]["sampling"]
        inputs = load_spatial_inputs(
            arguments.tracts,
            arguments.graph,
            arguments.preregistration,
        )
        result = fit_spatial_model(
            inputs,
            arguments.trace_output,
            arguments.public_output,
            draws=arguments.draws or int(sampling["posteriorDrawsPerChain"]),
            tune=arguments.tune or int(sampling["tuneDrawsPerChain"]),
            chains=arguments.chains or int(sampling["chains"]),
            cores=arguments.cores,
            target_accept=arguments.target_accept or float(sampling["targetAccept"]),
            random_seed=arguments.random_seed or int(sampling["randomSeed"]),
        )
    else:
        raise AssertionError(f"unhandled command: {arguments.command}")
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
