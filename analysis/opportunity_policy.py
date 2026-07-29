"""Core, dependency-free planning functions for Opportunity Policy Twin.

These functions intentionally separate descriptive targeting from causal evidence.
The priority score ranks tracts for review; it does not estimate treatment effects.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import log
from statistics import fmean, variance
from typing import Iterable, Mapping


@dataclass(frozen=True)
class PlanningAssumptions:
    """Transparent cost and evidence assumptions used in the policy sandbox."""

    household_service_cost: float = 4_000
    place_seed_cost: float = 2_000_000
    cmto_control_rate: float = 0.15
    cmto_treatment_rate: float = 0.53

    @property
    def cmto_intent_to_treat(self) -> float:
        return self.cmto_treatment_rate - self.cmto_control_rate


@dataclass(frozen=True)
class AllocationResult:
    mobility_budget: float
    place_budget: float
    households_served: int
    additional_opportunity_moves: int
    place_seeds: int


@dataclass(frozen=True)
class EmpiricalBayesResult:
    """Normal-normal empirical-Bayes estimates and fitted variance components."""

    estimates: list[float]
    reliabilities: list[float]
    grand_mean: float
    observed_variance: float
    mean_sampling_variance: float
    between_tract_variance: float


def allocate_budget(
    budget: float,
    mobility_share: float,
    assumptions: PlanningAssumptions = PlanningAssumptions(),
) -> AllocationResult:
    """Allocate a budget without combining incomparable outcomes.

    ``additional_opportunity_moves`` applies the published CMTO experimental
    benchmark as a planning scenario. ``place_seeds`` is capacity, not impact.
    """

    if budget < 0:
        raise ValueError("budget must be non-negative")
    if not 0 <= mobility_share <= 1:
        raise ValueError("mobility_share must be between 0 and 1")
    if assumptions.household_service_cost <= 0 or assumptions.place_seed_cost <= 0:
        raise ValueError("cost assumptions must be positive")

    mobility_budget = budget * mobility_share
    place_budget = budget - mobility_budget
    households = int(mobility_budget // assumptions.household_service_cost)
    additional_moves = round(households * assumptions.cmto_intent_to_treat)
    seeds = int(place_budget // assumptions.place_seed_cost)
    return AllocationResult(
        mobility_budget=mobility_budget,
        place_budget=place_budget,
        households_served=households,
        additional_opportunity_moves=additional_moves,
        place_seeds=seeds,
    )


def laplace_release_width(
    sample_size: int, epsilon: float, confidence: float = 0.95
) -> float:
    """Return the two-sided Laplace noise half-width for a bounded mean.

    The result is expressed in percentage points. It is a teaching diagnostic,
    not a disclosure authorization.
    """

    if sample_size <= 0:
        raise ValueError("sample_size must be positive")
    if epsilon <= 0:
        raise ValueError("epsilon must be positive")
    if not 0 < confidence < 1:
        raise ValueError("confidence must be between 0 and 1")

    sensitivity = 1 / sample_size
    scale = sensitivity / epsilon
    return -log(1 - confidence) * scale * 100


def weighted_priority(
    features: Mapping[str, float],
    weights: Mapping[str, float],
) -> float:
    """Compute a normalized 0–100 descriptive review priority."""

    required = {"mobility_need", "poverty", "child_reach", "precision"}
    if set(features) != required or set(weights) != required:
        raise ValueError(f"features and weights must contain exactly {sorted(required)}")
    if any(not 0 <= value <= 1 for value in features.values()):
        raise ValueError("features must be normalized to [0, 1]")
    if any(value < 0 for value in weights.values()):
        raise ValueError("weights must be non-negative")

    total = sum(weights.values())
    if total == 0:
        raise ValueError("at least one weight must be positive")
    return 100 * sum(features[key] * weights[key] for key in required) / total


def empirical_bayes_normal_means(
    estimates: Iterable[float],
    standard_errors: Iterable[float],
) -> EmpiricalBayesResult:
    """Shrink noisy tract estimates toward a precision-weighted grand mean.

    The between-tract variance uses a non-negative method-of-moments estimate:
    observed cross-tract variance minus mean sampling variance.
    """

    values = list(estimates)
    errors = list(standard_errors)
    if len(values) != len(errors) or not values:
        raise ValueError("estimates and standard_errors must have equal non-zero length")
    if any(error <= 0 for error in errors):
        raise ValueError("standard_errors must be positive")

    observed_variance = variance(values) if len(values) > 1 else 0.0
    mean_sampling_variance = fmean(error**2 for error in errors)
    between_variance = max(0.0, observed_variance - mean_sampling_variance)
    marginal_variances = [between_variance + error**2 for error in errors]
    inverse_variance_weights = [1 / value for value in marginal_variances]
    grand_mean = sum(
        value * weight for value, weight in zip(values, inverse_variance_weights)
    ) / sum(inverse_variance_weights)
    reliabilities = [
        between_variance / (between_variance + error**2)
        if between_variance > 0
        else 0.0
        for error in errors
    ]
    shrunk = [
        grand_mean + reliability * (value - grand_mean)
        for value, reliability in zip(values, reliabilities)
    ]
    return EmpiricalBayesResult(
        estimates=shrunk,
        reliabilities=reliabilities,
        grand_mean=grand_mean,
        observed_variance=observed_variance,
        mean_sampling_variance=mean_sampling_variance,
        between_tract_variance=between_variance,
    )


def percentile_ranks(values: Iterable[float]) -> list[float]:
    """Return empirical percentile ranks with average ranks for ties."""

    values_list = list(values)
    if not values_list:
        return []
    indexed = sorted(enumerate(values_list), key=lambda item: (item[1], item[0]))
    result = [0.0] * len(values_list)
    denominator = max(1, len(values_list) - 1)
    start = 0
    while start < len(indexed):
        end = start + 1
        while end < len(indexed) and indexed[end][1] == indexed[start][1]:
            end += 1
        average_rank = (start + end - 1) / 2
        percentile = average_rank / denominator
        for position in range(start, end):
            result[indexed[position][0]] = percentile
        start = end
    return result
