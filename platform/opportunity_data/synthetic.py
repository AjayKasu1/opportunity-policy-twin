from __future__ import annotations

import random
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq


def generate_synthetic_microdata(
    output: Path,
    *,
    rows: int = 10_000,
    seed: int = 20260728,
) -> dict[str, object]:
    """Generate explicitly synthetic program records for governance testing."""

    if rows < 100:
        raise ValueError("synthetic fixture must contain at least 100 rows")
    randomizer = random.Random(seed)
    races = ["pooled", "black", "hisp", "white"]
    sexes = ["female", "male"]
    records: dict[str, list[object]] = {
        "synthetic_person_id": [],
        "tract_id": [],
        "program_offer": [],
        "program_take_up": [],
        "adult_income_rank": [],
        "race": [],
        "sex": [],
        "parent_income_percentile": [],
    }
    for index in range(rows):
        tract = f"25{randomizer.randrange(1, 28):03d}{randomizer.randrange(1, 999999):06d}"
        offered = randomizer.random() < 0.5
        take_up = offered and randomizer.random() < 0.62
        parent_percentile = randomizer.randint(1, 100)
        baseline = 38 + 0.18 * parent_percentile
        treatment_shift = 2.4 if take_up else 0
        adult_rank = min(
            100,
            max(0, randomizer.gauss(baseline + treatment_shift, 11)),
        )
        records["synthetic_person_id"].append(f"SYN-{seed}-{index:06d}")
        records["tract_id"].append(tract)
        records["program_offer"].append(offered)
        records["program_take_up"].append(take_up)
        records["adult_income_rank"].append(round(adult_rank, 4))
        records["race"].append(randomizer.choice(races))
        records["sex"].append(randomizer.choice(sexes))
        records["parent_income_percentile"].append(parent_percentile)
    schema = pa.schema(
        [
            ("synthetic_person_id", pa.string()),
            ("tract_id", pa.string()),
            ("program_offer", pa.bool_()),
            ("program_take_up", pa.bool_()),
            ("adult_income_rank", pa.float64()),
            ("race", pa.string()),
            ("sex", pa.string()),
            ("parent_income_percentile", pa.int64()),
        ],
        metadata={
            b"synthetic": b"true",
            b"seed": str(seed).encode(),
            b"notice": (
                b"Artificial records for testing only; not Harvard, Census, "
                b"IRS, or Opportunity Insights microdata."
            ),
        },
    )
    table = pa.Table.from_pydict(records, schema=schema)
    output.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, output, compression="zstd", row_group_size=10_000)
    return {
        "rows": rows,
        "seed": seed,
        "bytes": output.stat().st_size,
        "synthetic": True,
        "output": str(output),
    }
