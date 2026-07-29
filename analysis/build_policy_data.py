#!/usr/bin/env python3
"""Build the browser-ready Massachusetts Opportunity Atlas subset.

Usage:
  python analysis/build_policy_data.py \
    --outcomes raw/tract_outcomes_simple.csv \
    --covariates raw/tract_covariates.csv \
    --output public/data/ma_opportunity_tracts.json
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from datetime import date
from pathlib import Path
from typing import Any

from opportunity_policy import (
    empirical_bayes_normal_means,
    percentile_ranks,
    weighted_priority,
)


COUNTIES = {
    1: "Barnstable",
    3: "Berkshire",
    5: "Bristol",
    7: "Dukes",
    9: "Essex",
    11: "Franklin",
    13: "Hampden",
    15: "Hampshire",
    17: "Middlesex",
    19: "Nantucket",
    21: "Norfolk",
    23: "Plymouth",
    25: "Suffolk",
    27: "Worcester",
}

SOURCE_URLS = {
    "outcomes": "https://www2.census.gov/ces/opportunity/tract_outcomes_simple.csv",
    "covariates": "https://www2.census.gov/ces/opportunity/tract_covariates.csv",
}


def number(value: str | None) -> float | None:
    if value is None or value.strip() == "":
        return None
    parsed = float(value)
    return parsed if math.isfinite(parsed) else None


def percentage(value: str | None) -> float | None:
    parsed = number(value)
    return round(parsed * 100, 2) if parsed is not None else None


def key(row: dict[str, str]) -> tuple[int, int, int]:
    return (int(row["state"]), int(row["county"]), int(row["tract"]))


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_massachusetts(path: Path) -> dict[tuple[int, int, int], dict[str, str]]:
    records: dict[tuple[int, int, int], dict[str, str]] = {}
    with path.open(newline="", encoding="utf-8-sig") as handle:
        for row in csv.DictReader(handle):
            if int(row["state"]) == 25:
                records[key(row)] = row
    return records


def build(outcomes_path: Path, covariates_path: Path) -> dict[str, Any]:
    outcomes = read_massachusetts(outcomes_path)
    covariates = read_massachusetts(covariates_path)
    tracts: list[dict[str, Any]] = []

    for tract_key, outcome in outcomes.items():
        covariate = covariates.get(tract_key)
        if not covariate:
            continue
        mobility = number(outcome["kfr_pooled_pooled_p25"])
        mobility_se = number(outcome["kfr_pooled_pooled_p25_se"])
        children = number(outcome["pooled_pooled_count"])
        poverty = number(covariate["poor_share2010"])
        if None in (mobility, mobility_se, children, poverty):
            continue

        state, county, tract = tract_key
        tracts.append(
            {
                "id": f"{state:02d}{county:03d}{tract:06d}",
                "county": COUNTIES.get(county, f"County {county:03d}"),
                "countyFips": f"{county:03d}",
                "tract": f"{tract:06d}",
                "commutingZone": outcome["czname"].strip(),
                "mobilityRaw": round(float(mobility) * 100, 2),
                "mobilitySe": round(float(mobility_se) * 100, 2),
                "incarcerationPrediction": percentage(
                    outcome["jail_pooled_pooled_p25"]
                ),
                "children": round(float(children)),
                "poverty": round(float(poverty) * 100, 2),
                "collegeShare": percentage(covariate["frac_coll_plus2010"]),
                "singleParentShare": percentage(
                    covariate["singleparent_share2010"]
                ),
                "shortCommuteShare": percentage(covariate["traveltime15_2010"]),
                "medianRent": (
                    round(value)
                    if (value := number(covariate["rent_twobed2015"])) is not None
                    else None
                ),
            }
        )

    eb = empirical_bayes_normal_means(
        (tract["mobilityRaw"] for tract in tracts),
        (tract["mobilitySe"] for tract in tracts),
    )
    for tract, estimate, reliability in zip(
        tracts, eb.estimates, eb.reliabilities
    ):
        tract["mobilityShrunk"] = round(estimate, 2)
        tract["reliability"] = round(reliability, 4)

    raw_mobility_ranks = percentile_ranks(tract["mobilityRaw"] for tract in tracts)
    shrunk_mobility_ranks = percentile_ranks(
        tract["mobilityShrunk"] for tract in tracts
    )
    poverty_ranks = percentile_ranks(tract["poverty"] for tract in tracts)
    child_ranks = percentile_ranks(math.log1p(tract["children"]) for tract in tracts)
    se_ranks = percentile_ranks(tract["mobilitySe"] for tract in tracts)
    weights = {
        "mobility_need": 0.40,
        "poverty": 0.25,
        "child_reach": 0.20,
        "precision": 0.15,
    }

    for index, tract in enumerate(tracts):
        features_raw = {
            "mobility_need": 1 - raw_mobility_ranks[index],
            "poverty": poverty_ranks[index],
            "child_reach": child_ranks[index],
            "precision": 1 - se_ranks[index],
        }
        features = {
            **features_raw,
            "mobility_need": 1 - shrunk_mobility_ranks[index],
        }
        tract["priority"] = round(weighted_priority(features, weights), 1)
        tract["priorityRaw"] = round(weighted_priority(features_raw, weights), 1)
        tract["features"] = {key: round(value, 4) for key, value in features.items()}
        tract["featuresRaw"] = {
            key: round(value, 4) for key, value in features_raw.items()
        }
        tract["mobilityRankShift"] = round(
            abs(raw_mobility_ranks[index] - shrunk_mobility_ranks[index])
            * max(1, len(tracts) - 1)
        )

    tracts.sort(key=lambda tract: (-tract["priority"], tract["id"]))
    county_counts: dict[str, int] = {}
    for tract in tracts:
        county_counts[tract["county"]] = county_counts.get(tract["county"], 0) + 1

    return {
        "schemaVersion": "2.0.0",
        "generatedOn": date.today().isoformat(),
        "scope": "Massachusetts, 2010 Census tract definitions",
        "recordCount": len(tracts),
        "sources": [
            {
                "name": "Opportunity Atlas tract outcomes (simplified)",
                "url": SOURCE_URLS["outcomes"],
                "sha256": sha256(outcomes_path),
            },
            {
                "name": "Opportunity Atlas tract covariates",
                "url": SOURCE_URLS["covariates"],
                "sha256": sha256(covariates_path),
            },
        ],
        "method": {
            "label": "Descriptive review priority, not a treatment effect",
            "weights": weights,
            "formula": "40% mobility need + 25% poverty + 20% child reach + 15% precision",
            "empiricalBayes": {
                "grandMean": round(eb.grand_mean, 4),
                "observedVariance": round(eb.observed_variance, 4),
                "meanSamplingVariance": round(eb.mean_sampling_variance, 4),
                "betweenTractVariance": round(eb.between_tract_variance, 4),
                "signalShare": round(
                    eb.between_tract_variance / eb.observed_variance, 4
                )
                if eb.observed_variance > 0
                else 0,
            },
        },
        "countyCounts": county_counts,
        "tracts": tracts,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--outcomes", required=True, type=Path)
    parser.add_argument("--covariates", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    payload = build(args.outcomes, args.covariates)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {payload['recordCount']} validated tracts to {args.output}")


if __name__ == "__main__":
    main()
