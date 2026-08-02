from __future__ import annotations

import base64
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import arviz as az
import numpy as np
import pymc as pm
import pytensor.tensor as pt
from scipy.linalg import pinvh
from scipy.stats import rankdata

from .spatial_graph import file_digest, object_digest


MODEL_SCHEMA_VERSION = "1.0.0"


@dataclass(frozen=True)
class SpatialInputs:
    geoids: list[str]
    values: np.ndarray
    standard_errors: np.ndarray
    components: list[list[int]]
    component_index: np.ndarray
    local_edges: list[list[tuple[int, int]]]
    icar_scaling: np.ndarray
    graph: dict[str, Any]
    preregistration: dict[str, Any]
    tract_digest: str
    graph_digest: str
    preregistration_digest: str


def _load_tract_values(path: Path) -> dict[str, tuple[float, float]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    rows = payload.get("tracts")
    if not isinstance(rows, list):
        raise ValueError("Massachusetts tract artifact must contain a tracts array")
    result: dict[str, tuple[float, float]] = {}
    for row in rows:
        geoid = str(row["id"])
        value = float(row["mobilityRaw"]) / 100.0
        standard_error = float(row["mobilitySe"]) / 100.0
        if not math.isfinite(value) or not 0 <= value <= 1:
            raise ValueError(f"invalid mobility value for {geoid}: {value}")
        if not math.isfinite(standard_error) or standard_error <= 0:
            raise ValueError(
                f"invalid mobility standard error for {geoid}: {standard_error}"
            )
        result[geoid] = (value, standard_error)
    return result


def _component_scaling(
    component_size: int,
    edges: list[tuple[int, int]],
) -> float:
    if component_size < 2:
        return 1.0
    adjacency = np.zeros((component_size, component_size), dtype=float)
    for left, right in edges:
        adjacency[left, right] = 1.0
        adjacency[right, left] = 1.0
    precision = np.diag(adjacency.sum(axis=1)) - adjacency
    generalized_inverse = pinvh(precision)
    variances = np.diag(generalized_inverse)
    if np.any(variances <= 0) or not np.all(np.isfinite(variances)):
        raise ValueError("ICAR generalized variance is not positive and finite")
    return float(np.exp(np.mean(np.log(variances))))


def load_spatial_inputs(
    tracts_path: Path,
    graph_path: Path,
    preregistration_path: Path,
) -> SpatialInputs:
    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    preregistration = json.loads(preregistration_path.read_text(encoding="utf-8"))
    tract_values = _load_tract_values(tracts_path)
    geoids = [str(node["geoId"]) for node in graph["nodes"]]
    if set(geoids) != set(tract_values):
        raise ValueError("spatial graph and tract data contain different GEOID sets")
    if graph.get("preregistrationDigest") != file_digest(preregistration_path):
        raise ValueError("spatial graph was not built from this preregistration")
    graph_without_digest = dict(graph)
    observed_graph_digest = graph_without_digest.pop("graphDigest")
    if object_digest(graph_without_digest) != observed_graph_digest:
        raise ValueError("spatial graph digest does not match its contents")

    index = {geoid: position for position, geoid in enumerate(geoids)}
    components: list[list[int]] = []
    component_index = np.empty(len(geoids), dtype=int)
    local_edges: list[list[tuple[int, int]]] = []
    global_edges = [(index[left], index[right]) for left, right in graph["edges"]]
    for component_position, record in enumerate(graph["components"]):
        indices = [index[str(geoid)] for geoid in record["geoids"]]
        components.append(indices)
        component_index[indices] = component_position
        local_index = {global_index: local for local, global_index in enumerate(indices)}
        component_edges = [
            (local_index[left], local_index[right])
            for left, right in global_edges
            if left in local_index and right in local_index
        ]
        local_edges.append(component_edges)

    icar_scaling = np.array(
        [
            _component_scaling(len(component), edges)
            for component, edges in zip(components, local_edges, strict=True)
        ]
    )
    return SpatialInputs(
        geoids=geoids,
        values=np.array([tract_values[geoid][0] for geoid in geoids]),
        standard_errors=np.array([tract_values[geoid][1] for geoid in geoids]),
        components=components,
        component_index=component_index,
        local_edges=local_edges,
        icar_scaling=icar_scaling,
        graph=graph,
        preregistration=preregistration,
        tract_digest=file_digest(tracts_path),
        graph_digest=str(observed_graph_digest),
        preregistration_digest=file_digest(preregistration_path),
    )


def build_bym2_model(
    inputs: SpatialInputs,
    *,
    observed_indices: np.ndarray | None = None,
) -> pm.Model:
    observed = (
        np.arange(len(inputs.geoids), dtype=int)
        if observed_indices is None
        else np.asarray(observed_indices, dtype=int)
    )
    component_counts = np.bincount(
        inputs.component_index,
        minlength=len(inputs.components),
    ).astype(float)
    component_weights = component_counts / component_counts.sum()

    with pm.Model(coords={"tract": inputs.geoids}) as model:
        statewide_mean = pm.Normal("statewide_mean", mu=0.5, sigma=0.25)
        total_latent_sd = pm.HalfNormal("total_latent_sd", sigma=0.10)
        spatial_fraction = pm.Beta("spatial_fraction", alpha=0.5, beta=0.5)
        component_sd = pm.HalfNormal("component_sd", sigma=0.05)
        component_raw = pm.Normal(
            "component_raw",
            mu=0,
            sigma=1,
            shape=len(inputs.components),
        )
        centered_components = component_raw - pt.sum(
            component_raw * pt.as_tensor_variable(component_weights)
        )
        independent_raw = pm.Normal(
            "independent_raw",
            mu=0,
            sigma=1,
            dims="tract",
        )
        structured = pt.zeros(len(inputs.geoids))
        for component_position, (indices, edges, scaling) in enumerate(
            zip(
                inputs.components,
                inputs.local_edges,
                inputs.icar_scaling,
                strict=True,
            )
        ):
            if len(indices) == 1:
                continue
            field = pm.Flat(
                f"icar_component_{component_position + 1}",
                shape=len(indices),
                initval=np.zeros(len(indices)),
            )
            left = np.array([edge[0] for edge in edges], dtype=int)
            right = np.array([edge[1] for edge in edges], dtype=int)
            pair_penalty = -0.5 * pt.sum(pt.square(field[left] - field[right]))
            zero_sum_penalty = -0.5 * pt.square(
                pt.sum(field) / (0.001 * len(indices))
            )
            pm.Potential(
                f"icar_logp_component_{component_position + 1}",
                pair_penalty + zero_sum_penalty,
            )
            structured = pt.set_subtensor(
                structured[np.asarray(indices, dtype=int)],
                field / math.sqrt(float(scaling)),
            )

        latent = pm.Deterministic(
            "latent_mobility",
            statewide_mean
            + component_sd * centered_components[inputs.component_index]
            + total_latent_sd
            * (
                pt.sqrt(spatial_fraction) * structured
                + pt.sqrt(1 - spatial_fraction) * independent_raw
            ),
            dims="tract",
        )
        pm.Normal(
            "published_mobility",
            mu=latent[observed],
            sigma=inputs.standard_errors[observed],
            observed=inputs.values[observed],
        )
    return model


def _diagnostics(idata: az.InferenceData) -> dict[str, object]:
    variables = [
        "statewide_mean",
        "total_latent_sd",
        "spatial_fraction",
        "component_sd",
        "latent_mobility",
    ]
    rhat = az.rhat(idata, var_names=variables).to_array().values
    ess = az.ess(idata, var_names=variables, method="bulk").to_array().values
    divergences = int(idata.sample_stats["diverging"].sum().item())
    return {
        "maximumRHat": float(np.nanmax(rhat)),
        "minimumBulkEffectiveSampleSize": float(np.nanmin(ess)),
        "divergences": divergences,
        "chains": int(idata.posterior.sizes["chain"]),
        "posteriorDrawsPerChain": int(idata.posterior.sizes["draw"]),
    }


def _quantized_draws(draws: np.ndarray) -> str:
    clipped = np.clip(draws, 0, 1)
    quantized = np.rint(clipped * 65535).astype("<u2")
    return base64.b64encode(quantized.tobytes()).decode("ascii")


def summarize_spatial_fit(
    inputs: SpatialInputs,
    idata: az.InferenceData,
    *,
    maximum_public_draws: int = 512,
) -> dict[str, object]:
    latent = (
        idata.posterior["latent_mobility"]
        .stack(sample=("chain", "draw"))
        .transpose("sample", "tract")
        .values
    )
    if latent.shape[0] > maximum_public_draws:
        selected = np.linspace(
            0,
            latent.shape[0] - 1,
            maximum_public_draws,
            dtype=int,
        )
        public_draws = latent[selected]
    else:
        public_draws = latent
    posterior_ranks = np.vstack(
        [rankdata(-draw, method="average") for draw in latent]
    )
    raw_ranks = rankdata(-inputs.values, method="average")
    top_cutoff = math.ceil(len(inputs.geoids) * 0.10)
    diagnostics = _diagnostics(idata)
    thresholds = inputs.preregistration["diagnostics"]
    diagnostics["passesFrozenThresholds"] = bool(
        diagnostics["maximumRHat"] <= float(thresholds["maximumRHat"])
        and diagnostics["minimumBulkEffectiveSampleSize"]
        >= float(thresholds["minimumBulkEffectiveSampleSize"])
        and diagnostics["divergences"] <= int(thresholds["maximumDivergences"])
    )

    records: list[dict[str, object]] = []
    for index, geoid in enumerate(inputs.geoids):
        estimate_quantiles = np.quantile(latent[:, index], [0.025, 0.5, 0.975])
        rank_quantiles = np.quantile(posterior_ranks[:, index], [0.025, 0.5, 0.975])
        records.append(
            {
                "geoId": geoid,
                "rawEstimate": round(float(inputs.values[index] * 100), 4),
                "publishedStandardError": round(
                    float(inputs.standard_errors[index] * 100), 4
                ),
                "rawRank": round(float(raw_ranks[index]), 2),
                "posteriorEstimate": round(float(estimate_quantiles[1] * 100), 4),
                "posteriorInterval95": [
                    round(float(estimate_quantiles[0] * 100), 4),
                    round(float(estimate_quantiles[2] * 100), 4),
                ],
                "posteriorRankMedian": round(float(rank_quantiles[1]), 2),
                "posteriorRankInterval95": [
                    round(float(rank_quantiles[0]), 2),
                    round(float(rank_quantiles[2]), 2),
                ],
                "probabilityTop10Percent": round(
                    float(np.mean(posterior_ranks[:, index] <= top_cutoff)), 6
                ),
                "componentId": int(inputs.component_index[index] + 1),
                "posteriorDrawsU16Base64": _quantized_draws(public_draws[:, index]),
            }
        )

    hyperparameters = {
        name: {
            "median": float(idata.posterior[name].median().item()),
            "interval95": [
                float(idata.posterior[name].quantile(0.025).item()),
                float(idata.posterior[name].quantile(0.975).item()),
            ],
        }
        for name in [
            "statewide_mean",
            "total_latent_sd",
            "spatial_fraction",
            "component_sd",
        ]
    }
    payload: dict[str, object] = {
        "schemaVersion": MODEL_SCHEMA_VERSION,
        "status": "VALIDATED" if diagnostics["passesFrozenThresholds"] else "FAILED",
        "artifactDate": inputs.preregistration["frozenOn"],
        "scope": inputs.preregistration["scope"],
        "interpretation": {
            "primaryVerdict": "Raw published comparisons remain primary.",
            "posteriorRole": "Model-dependent spatial context only.",
            "posteriorDrawEncoding": "Unsigned 16-bit values on [0, 65535] mapping linearly to rank fractions on [0, 1].",
        },
        "sourceDigests": {
            "tractArtifact": inputs.tract_digest,
            "graph": inputs.graph_digest,
            "preregistration": inputs.preregistration_digest,
        },
        "componentCount": len(inputs.components),
        "componentSizes": [len(component) for component in inputs.components],
        "icarGeneralizedVarianceScaling": [
            float(value) for value in inputs.icar_scaling
        ],
        "publicPosteriorDrawsPerTract": int(public_draws.shape[0]),
        "diagnostics": diagnostics,
        "hyperparameters": hyperparameters,
        "tracts": records,
    }
    payload["spatialModelDigest"] = object_digest(payload)
    return payload


def fit_spatial_model(
    inputs: SpatialInputs,
    trace_output: Path,
    public_output: Path,
    *,
    draws: int,
    tune: int,
    chains: int,
    target_accept: float,
    random_seed: int,
    cores: int | None = None,
) -> dict[str, object]:
    model = build_bym2_model(inputs)
    with model:
        idata = pm.sample(
            draws=draws,
            tune=tune,
            chains=chains,
            cores=cores or min(chains, 4),
            target_accept=target_accept,
            random_seed=random_seed,
            return_inferencedata=True,
            progressbar=True,
        )
    trace_output.parent.mkdir(parents=True, exist_ok=True)
    idata.to_netcdf(trace_output)
    payload = summarize_spatial_fit(inputs, idata)
    public_output.parent.mkdir(parents=True, exist_ok=True)
    temporary = public_output.with_suffix(public_output.suffix + ".tmp")
    temporary.write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    temporary.replace(public_output)
    return {
        "traceOutput": str(trace_output),
        "publicOutput": str(public_output),
        "status": payload["status"],
        "spatialModelDigest": payload["spatialModelDigest"],
        "diagnostics": payload["diagnostics"],
    }
