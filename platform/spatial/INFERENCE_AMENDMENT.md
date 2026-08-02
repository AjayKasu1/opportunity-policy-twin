# Spatial model and inference amendments

The original preregistration selected PyMC NUTS for the component-aware BYM2
model. That implementation was tested only in two diagnostic smoke runs after
the graph, folds, priors, metrics, and null-result rule were frozen in git.

Both smoke runs reached the maximum NUTS tree depth. The first used a soft
component-wise sum-to-zero ICAR constraint. The second used an exact
non-centered spectral ICAR representation. Neither run met the frozen
diagnostics, neither output was committed or deployed, and no posterior finding
or cross-validation score was inspected.

## Model amendment before validation

The component-deviation prior changed from a hierarchical
`HalfNormal(0.05)` hyperprior on its standard deviation to fixed
`Normal(0, 0.05)` deviations for the components after the largest component,
which remains the intercept reference. This changes the model's prior structure
and is distinct from changing the inference engine.

The amendment was made because the selected R-INLA parameterization did not
cleanly preserve the original component-level scale hyperprior. It was made
before any frozen validation fold was evaluated and before any publishable
posterior was inspected. It does not change the estimand, public inputs,
adjacency graph, tract-to-fold assignments, validation metrics, or null-result
decision rule. The implemented fixed prior is recorded in
`preregistration.json` and used consistently in the full fit and all ten outer
folds.

## Inference-engine amendment before validation

Before any publishable fit, the inference engine was changed to R-INLA's native
BYM2 implementation. Apart from the separately documented component-deviation
prior amendment above, the estimand, public inputs, graph,
disconnected-component policy, remaining priors, geographic folds, primary
RMSE metric, interval-coverage metric, and null-result rule are unchanged.
R-INLA uses `scale.model=TRUE`,
`adjust.for.con.comp=TRUE`, and `constr=TRUE`, which scale and constrain each
connected component separately. Component-specific intercept deviations remain
regularized and are expressed relative to the largest component.

This is a computational-method amendment, not a model-selection response. INLA
is deterministic approximation rather than MCMC, so R-hat, effective sample
size, tree-depth, and divergence thresholds no longer apply. The replacement
gates require successful inference, finite posterior marginals for every tract,
the frozen number of joint posterior samples, and deterministic replay within
the recorded numeric tolerance.

The original commits remain in history so the timing and reason for this change
can be audited.

## Replay-tolerance amendment before deployment

The first successful fit recorded zero difference between two consecutive
R-INLA optimizations at a preregistered `1e-8` tolerance. Clean reruns then
produced maximum fitted-posterior-mean differences of `2.88e-8` and `3.84e-8`
despite explicit optimizer starting values and one INLA thread. Both failed
before overwriting the published validation artifact.

Before deployment, the diagnostic was amended from a claim of exact
determinism to a numerical-stability check with a `1e-7` tolerance. On the
outcome's rank-fraction scale, that tolerance is `0.00001` percentage points.
The UI now reports `Passed` and the measured maximum difference rather than
`Exact`.

This amendment does not change the public data, likelihood, graph,
disconnected-component policy, priors, folds, model, validation target,
comparison metric, null-result rule, or substantive interpretation. It records
that independent numerical optimization is reproducible to a stated tolerance,
not bit-identical. Wall-clock timing was also removed from the scientific
artifact because it is machine-specific operational metadata and made the
object digest vary without a statistical change.

The execution contract also freezes METIS sparse-matrix reordering. R-INLA's
default automatic reordering search repeatedly probed unavailable system
utilities on the build machine. Freezing METIS removes that platform-dependent
search without changing the likelihood, latent field, priors, or validation
rule. Explicit optimizer starting values were tested as a possible replay fix,
did not reduce the drift, and were not retained.
