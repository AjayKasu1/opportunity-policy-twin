from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)


Race = Literal["pooled", "black", "hisp", "white", "asian", "natam"]
Sex = Literal["pooled", "female", "male"]
Purpose = Literal["descriptive", "causal"]
Analysis = Literal["lookup", "rank"]
SortField = Literal["geo_id", "value", "cell_count"]
ClaimType = Literal["descriptive_comparison", "causal_effect"]
ClaimDirection = Literal["greater_than", "less_than"]
GeoId = Annotated[str, StringConstraints(pattern=r"^\d{11}$")]


@dataclass(frozen=True)
class VariableSpec:
    variable_name: str
    kind: str
    statistic: str
    outcome: str | None = None
    outcome_label: str | None = None
    race: str | None = None
    sex: str | None = None
    parent_percentile: int | None = None
    cohort: str | None = None
    transform: str = "level"
    paired_value: str | None = None
    paired_standard_error: str | None = None
    paired_count: str | None = None
    description: str | None = None

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


class QuerySpec(BaseModel):
    """The only query shape accepted by the analytical engine."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    geo_level: Literal["tract"] = "tract"
    outcome: str
    race: Race = "pooled"
    sex: Sex = "pooled"
    parent_percentile: int = Field(default=25, ge=1, le=100)
    state_fips: str | None = Field(default=None, pattern=r"^\d{2}$")
    county_fips: str | None = Field(default=None, pattern=r"^\d{5}$")
    geo_ids: list[GeoId] | None = Field(default=None, max_length=100)
    purpose: Purpose = "descriptive"
    analysis: Analysis = "lookup"
    order_by: SortField = "geo_id"
    descending: bool = False
    limit: int = Field(default=25, ge=1, le=500)

    @field_validator("outcome")
    @classmethod
    def normalized_outcome(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not normalized or not normalized.replace("_", "").isalnum():
            raise ValueError("outcome must be a registry identifier")
        return normalized

    @field_validator("geo_ids")
    @classmethod
    def unique_geo_ids(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        if len(set(value)) != len(value):
            raise ValueError("geo_ids cannot contain duplicates")
        return value


class ClaimTarget(BaseModel):
    """One population and geography referenced by a ClaimSpec."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    geo_id: GeoId
    outcome: str
    race: Race = "pooled"
    sex: Sex = "pooled"
    parent_percentile: int = Field(default=25, ge=1, le=100)

    @field_validator("outcome")
    @classmethod
    def normalized_outcome(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not normalized or not normalized.replace("_", "").isalnum():
            raise ValueError("outcome must be a registry identifier")
        return normalized


class ClaimSpec(BaseModel):
    """The only claim shape accepted by the deterministic auditor."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    claim_type: ClaimType = "descriptive_comparison"
    direction: ClaimDirection = "greater_than"
    left: ClaimTarget
    right: ClaimTarget

    @model_validator(mode="after")
    def distinct_geographies(self) -> "ClaimSpec":
        if self.left.geo_id == self.right.geo_id:
            raise ValueError("left and right geo_id values must differ")
        return self
