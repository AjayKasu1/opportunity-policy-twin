#!/usr/bin/env python3
"""Build the browser-ready 2026 connection-based revitalization shortlist."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from datetime import date
from pathlib import Path
from typing import Any

from opportunity_policy import percentile_ranks


SOURCE_URLS = {
    "all": "https://opportunityinsights.org/wp-content/uploads/2026/01/HOPEVI_All_Candidate_Neighborhoods.csv",
    "selected": "https://opportunityinsights.org/wp-content/uploads/2026/01/HOPEVI_Candidate_Neighborhoods_For_Connection_Based_Revitalization.csv",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_number(value: str | None) -> float | None:
    if value is None:
        return None
    cleaned = (
        value.strip()
        .replace(",", "")
        .replace("$", "")
        .replace("%", "")
        .replace('"', "")
    )
    if not cleaned:
        return None
    parsed = float(cleaned)
    return parsed if math.isfinite(parsed) else None


def read_by_tract(path: Path) -> dict[str, dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        return {
            row["tract_code_2010"].strip().zfill(11): row
            for row in csv.DictReader(handle)
        }


def coordinate_is_plausible(state: str, latitude: float, longitude: float) -> bool:
    if not (18 <= latitude <= 72 and -180 <= longitude <= -65):
        return False
    if state == "AK":
        return latitude >= 50 and longitude <= -129
    if state == "HI":
        return 18 <= latitude <= 23 and -161 <= longitude <= -154
    return 24 <= latitude <= 50 and -126 <= longitude <= -65


def build(all_path: Path, selected_path: Path) -> dict[str, Any]:
    all_tracts = read_by_tract(all_path)
    selected = read_by_tract(selected_path)
    candidates: list[dict[str, Any]] = []

    for tract_id, selected_row in selected.items():
        details = all_tracts.get(tract_id, {})
        gap = parse_number(selected_row.get("opportunity_gap"))
        mobility = parse_number(selected_row.get("upward_mobility"))
        poverty = parse_number(selected_row.get("poverty_rate_2020"))
        latitude = parse_number(selected_row.get("lat"))
        longitude = parse_number(selected_row.get("lon"))
        children = parse_number(details.get("child_pop_2020"))
        if None in (gap, mobility, poverty, latitude, longitude):
            continue

        state = selected_row["state"].strip()
        candidates.append(
            {
                "id": tract_id,
                "tract2020": selected_row["tract_code_2020"].strip().zfill(11),
                "city": selected_row["city"].strip(),
                "state": state,
                "msa": selected_row["msa_name"].strip(),
                "neighborhood": details.get("neighborhood", "").strip() or None,
                "latitude": round(float(latitude), 6),
                "longitude": round(float(longitude), 6),
                "coordinateQuality": (
                    "plausible"
                    if coordinate_is_plausible(
                        state, float(latitude), float(longitude)
                    )
                    else "review"
                ),
                "opportunityGap": round(float(gap) * 100, 2),
                "upwardMobility": round(float(mobility) * 100, 2),
                "nearbyAdultIncome": (
                    round(value * 100, 2)
                    if (
                        value := parse_number(
                            details.get("adult_income_nearest_10_tracts")
                        )
                    )
                    is not None
                    else None
                ),
                "poverty": round(float(poverty), 2),
                "medianHouseholdIncome": (
                    round(value)
                    if (
                        value := parse_number(
                            selected_row.get("median_household_income_2020")
                        )
                    )
                    is not None
                    else None
                ),
                "population": (
                    round(value)
                    if (value := parse_number(details.get("total_pop_2020")))
                    is not None
                    else None
                ),
                "children": round(children) if children is not None else None,
            }
        )

    gap_ranks = percentile_ranks(item["opportunityGap"] for item in candidates)
    poverty_ranks = percentile_ranks(item["poverty"] for item in candidates)
    child_values = [
        math.log1p(item["children"]) if item["children"] is not None else 0
        for item in candidates
    ]
    child_ranks = percentile_ranks(child_values)
    for index, candidate in enumerate(candidates):
        features = {
            "connection_gap": gap_ranks[index],
            "poverty": poverty_ranks[index],
            "child_reach": child_ranks[index],
        }
        candidate["features"] = {
            key: round(value, 4) for key, value in features.items()
        }
        candidate["reviewPriority"] = round(
            100
            * (
                0.55 * features["connection_gap"]
                + 0.25 * features["poverty"]
                + 0.20 * features["child_reach"]
            ),
            1,
        )

    candidates.sort(key=lambda item: (-item["reviewPriority"], item["id"]))
    state_counts: dict[str, int] = {}
    for item in candidates:
        state_counts[item["state"]] = state_counts.get(item["state"], 0) + 1

    return {
        "schemaVersion": "1.0.0",
        "generatedOn": date.today().isoformat(),
        "recordCount": len(candidates),
        "scope": "United States · officially selected connection-based revitalization candidates",
        "paper": {
            "title": "Creating High-Opportunity Neighborhoods: Evidence from the HOPE VI Program",
            "date": "January 2026",
            "url": "https://opportunityinsights.org/paper/hopevi/",
        },
        "sources": [
            {
                "name": "All candidate neighborhoods",
                "url": SOURCE_URLS["all"],
                "sha256": sha256(all_path),
            },
            {
                "name": "Selected candidate neighborhoods",
                "url": SOURCE_URLS["selected"],
                "sha256": sha256(selected_path),
            },
        ],
        "method": {
            "label": "Review priority within OI's published shortlist, not a funding recommendation",
            "weights": {
                "connection_gap": 0.55,
                "poverty": 0.25,
                "child_reach": 0.20,
            },
        },
        "stateCounts": state_counts,
        "candidates": candidates,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--all", required=True, type=Path)
    parser.add_argument("--selected", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    payload = build(args.all, args.selected)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {payload['recordCount']} candidates to {args.output}")


if __name__ == "__main__":
    main()
