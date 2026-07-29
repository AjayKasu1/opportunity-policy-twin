from __future__ import annotations

import re

from .models import VariableSpec


RACES = ("pooled", "black", "hisp", "white", "asian", "natam")
SEXES = ("pooled", "female", "male")
IDENTIFIERS = {
    "state",
    "county",
    "tract",
    "cz",
    "czname",
    "county_name",
    "state_name",
}
OUTCOME_LABELS = {
    "kfr": "Household income rank in adulthood",
    "jail": "Predicted incarceration rate",
    "teenbrth": "Teen birth rate",
    "college": "College attendance rate",
    "married": "Marriage rate",
    "working": "Employment rate",
}

ESTIMATE_PATTERN = re.compile(
    rf"^(?P<outcome>[a-z][a-z0-9]*)_"
    rf"(?P<race>{'|'.join(RACES)})_"
    rf"(?P<sex>{'|'.join(SEXES)})_"
    r"p(?P<percentile>\d{1,3})"
    r"(?:_(?P<cohort>\d{4}))?"
    r"(?:_(?P<statistic>se|reliab))?$"
)
COUNT_PATTERN = re.compile(
    rf"^(?P<race>{'|'.join(RACES)})_(?P<sex>{'|'.join(SEXES)})_count$"
)


def _description(
    outcome: str,
    race: str,
    sex: str,
    parent_percentile: int,
    statistic: str,
    transform: str,
) -> str:
    label = OUTCOME_LABELS.get(outcome, outcome.replace("_", " "))
    subgroup = f"{race} race, {sex} sex"
    base = (
        f"{label} for the {subgroup} subgroup among children whose parents "
        f"were at percentile {parent_percentile}"
    )
    if transform == "change":
        base = f"Change in {base[0].lower()}{base[1:]}"
    if statistic == "standard_error":
        return f"Standard error for {base[0].lower()}{base[1:]}"
    if statistic == "reliability":
        return f"Published reliability flag for {base[0].lower()}{base[1:]}"
    return base


def parse_variable(variable_name: str) -> VariableSpec:
    """Parse an OI wide-column name without silently guessing unknown fields."""

    normalized = variable_name.strip().lower()
    if normalized in IDENTIFIERS:
        return VariableSpec(
            variable_name=variable_name,
            kind="identifier",
            statistic="identifier",
            description=f"Geographic identifier: {normalized}",
        )

    count_match = COUNT_PATTERN.match(normalized)
    if count_match:
        race = count_match.group("race")
        sex = count_match.group("sex")
        return VariableSpec(
            variable_name=variable_name,
            kind="cell_count",
            statistic="count",
            race=race,
            sex=sex,
            description=f"Published cell count for {race} race, {sex} sex",
        )

    transform = "level"
    estimate_name = normalized
    if estimate_name.startswith("change_"):
        transform = "change"
        estimate_name = estimate_name.removeprefix("change_")

    estimate_match = ESTIMATE_PATTERN.match(estimate_name)
    if not estimate_match:
        return VariableSpec(
            variable_name=variable_name,
            kind="unknown",
            statistic="unknown",
            description="Unparsed source column; retained in the registry for review",
        )

    outcome = estimate_match.group("outcome")
    race = estimate_match.group("race")
    sex = estimate_match.group("sex")
    parent_percentile = int(estimate_match.group("percentile"))
    cohort = estimate_match.group("cohort")
    statistic_token = estimate_match.group("statistic")
    statistic = {
        "se": "standard_error",
        "reliab": "reliability",
        None: "estimate",
    }[statistic_token]
    kind = {
        "estimate": "estimate",
        "standard_error": "standard_error",
        "reliability": "reliability",
    }[statistic]
    return VariableSpec(
        variable_name=variable_name,
        kind=kind,
        statistic=statistic,
        outcome=outcome,
        outcome_label=OUTCOME_LABELS.get(outcome, outcome.replace("_", " ").title()),
        race=race,
        sex=sex,
        parent_percentile=parent_percentile,
        cohort=cohort,
        transform=transform,
        description=_description(
            outcome,
            race,
            sex,
            parent_percentile,
            statistic,
            transform,
        ),
    )


def count_column_for(spec: VariableSpec) -> str | None:
    if spec.kind not in {"estimate", "standard_error", "reliability"}:
        return None
    if spec.race is None or spec.sex is None:
        return None
    return f"{spec.race}_{spec.sex}_count"


def value_column_for(spec: VariableSpec) -> str | None:
    if spec.kind not in {"estimate", "standard_error", "reliability"}:
        return None
    parts = []
    if spec.transform == "change":
        parts.append("change")
    parts.extend(
        [
            str(spec.outcome),
            str(spec.race),
            str(spec.sex),
            f"p{spec.parent_percentile}",
        ]
    )
    if spec.cohort:
        parts.append(spec.cohort)
    return "_".join(parts)
