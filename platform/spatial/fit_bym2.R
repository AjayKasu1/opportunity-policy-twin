#!/usr/bin/env Rscript

suppressPackageStartupMessages({
  library(INLA)
  library(jsonlite)
  library(Matrix)
})

args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 6) {
  stop(paste(
    "Usage: fit_bym2.R INPUT_CSV INLA_GRAPH PREREGISTRATION INPUT_MANIFEST",
    "OUTPUT_DIR SAMPLE_COUNT"
  ))
}

input_csv <- normalizePath(args[[1]], mustWork = TRUE)
graph_path <- normalizePath(args[[2]], mustWork = TRUE)
prereg_path <- normalizePath(args[[3]], mustWork = TRUE)
input_manifest_path <- normalizePath(args[[4]], mustWork = TRUE)
output_dir <- args[[5]]
sample_count <- as.integer(args[[6]])
dir.create(output_dir, recursive = TRUE, showWarnings = FALSE)

prereg <- fromJSON(prereg_path, simplifyVector = FALSE)
input_manifest <- fromJSON(input_manifest_path, simplifyVector = FALSE)
seed <- as.integer(prereg$models$spatial$inference$randomSeed)
expected_samples <- as.integer(prereg$models$spatial$inference$jointPosteriorSamples)
if (sample_count != expected_samples) {
  stop("Sample count differs from the frozen preregistration")
}

data <- read.csv(
  input_csv,
  stringsAsFactors = FALSE,
  colClasses = c("integer", "character", rep("numeric", 5))
)
required_columns <- c(
  "spatial_id", "geo_id", "value", "standard_error", "cell_count", "fold", "component_id"
)
if (!identical(names(data), required_columns)) stop("Unexpected spatial input columns")
if (nrow(data) != as.integer(input_manifest$rowCount)) stop("Spatial input row count mismatch")
if (any(!is.finite(data$value)) || any(!is.finite(data$standard_error)) ||
    any(data$standard_error <= 0)) stop("Spatial input contains invalid estimates")
if (!identical(data$spatial_id, seq_len(nrow(data)))) stop("spatial_id must be contiguous")

graph <- inla.read.graph(graph_path)
if (graph$n != nrow(data)) stop("INLA graph and data have different node counts")
inla.setOption(num.threads = "1:1")

data$component_2 <- as.integer(data$component_id == 2)
data$component_3 <- as.integer(data$component_id == 3)

precision_prior <- paste0(
  "expression: sigma=exp(-0.5*x); ",
  "logdens=-0.5*pow(sigma/0.10;2)-0.5*x; return(logdens);"
)
mixing_prior <- paste0(
  "expression: phi=exp(x)/(1+exp(x)); ",
  "logdens=0.5*log(phi)+0.5*log(1-phi); return(logdens);"
)

run_model <- function(observed) {
  model_data <- data
  model_data$observed <- observed
  fit <- inla(
    observed ~ 1 + component_2 + component_3 +
      f(
        spatial_id,
        model = "bym2",
        graph = graph,
        constr = TRUE,
        scale.model = TRUE,
        adjust.for.con.comp = TRUE,
        hyper = list(
          prec = list(prior = precision_prior),
          phi = list(prior = mixing_prior)
        )
      ),
    data = model_data,
    family = "gaussian",
    scale = 1 / (data$standard_error^2),
    control.family = list(
      hyper = list(prec = list(initial = 0, fixed = TRUE))
    ),
    control.fixed = list(
      mean.intercept = 0.5,
      prec.intercept = 16,
      mean = 0,
      prec = 400
    ),
    control.predictor = list(compute = TRUE),
    control.compute = list(config = TRUE),
    control.inla = list(reordering = "metis"),
    num.threads = "1:1",
    verbose = FALSE
  )
  if (!isTRUE(fit$ok)) stop("R-INLA did not report a successful fit")
  if (nrow(fit$summary.fitted.values) != nrow(data)) stop("Incomplete predictor marginals")
  if (any(!is.finite(as.matrix(fit$summary.fitted.values)))) {
    stop("Non-finite predictor marginal")
  }
  fit
}

sample_predictors <- function(fit, count, sample_seed) {
  samples <- inla.posterior.sample(
    count,
    fit,
    selection = list(Predictor = seq_len(nrow(data))),
    seed = as.integer(sample_seed),
    parallel.configs = FALSE,
    num.threads = "1:1"
  )
  matrix <- t(vapply(samples, function(sample) sample$latent[, 1], numeric(nrow(data))))
  if (!identical(dim(matrix), c(count, nrow(data)))) stop("Unexpected joint sample shape")
  if (any(!is.finite(matrix))) stop("Non-finite joint posterior draw")
  matrix
}

frame_records <- function(frame) {
  lapply(seq_len(nrow(frame)), function(index) {
    row <- as.list(frame[index, , drop = FALSE])
    c(list(parameter = rownames(frame)[[index]]), row)
  })
}

quantiles <- function(values) {
  unname(quantile(values, probs = c(0.025, 0.5, 0.975), names = FALSE, type = 8))
}

log_mean_exp <- function(values) {
  maximum <- max(values)
  maximum + log(mean(exp(values - maximum)))
}

full_fit <- run_model(data$value)
joint_draws <- sample_predictors(full_fit, sample_count, seed)

replay_fit <- run_model(data$value)
replay_delta <- max(abs(
  full_fit$summary.fitted.values$mean - replay_fit$summary.fitted.values$mean
))
replay_tolerance <- as.numeric(prereg$diagnostics$deterministicReplayTolerance)
if (!is.finite(replay_delta) || replay_delta > replay_tolerance) {
  stop(sprintf(
    "Deterministic replay delta %.17g exceeded the frozen tolerance %.17g",
    replay_delta,
    replay_tolerance
  ))
}
rm(replay_fit)

rank_draws <- t(apply(joint_draws, 1, function(draw) rank(-draw, ties.method = "average")))
top_threshold <- ceiling(0.10 * nrow(data))
summary_rows <- data.frame(
  geo_id = data$geo_id,
  raw_value = data$value,
  raw_standard_error = data$standard_error,
  posterior_mean = colMeans(joint_draws),
  posterior_sd = apply(joint_draws, 2, sd),
  posterior_q025 = apply(joint_draws, 2, quantile, probs = 0.025, names = FALSE, type = 8),
  posterior_median = apply(joint_draws, 2, quantile, probs = 0.5, names = FALSE, type = 8),
  posterior_q975 = apply(joint_draws, 2, quantile, probs = 0.975, names = FALSE, type = 8),
  raw_rank = rank(-data$value, ties.method = "average"),
  posterior_rank_median = apply(rank_draws, 2, quantile, probs = 0.5, names = FALSE, type = 8),
  posterior_rank_q025 = apply(rank_draws, 2, quantile, probs = 0.025, names = FALSE, type = 8),
  posterior_rank_q975 = apply(rank_draws, 2, quantile, probs = 0.975, names = FALSE, type = 8),
  probability_top_10_percent = colMeans(rank_draws <= top_threshold),
  component_id = data$component_id,
  fold = data$fold
)
write.csv(summary_rows, file.path(output_dir, "posterior_summary.csv"), row.names = FALSE)

draw_frame <- as.data.frame(joint_draws)
names(draw_frame) <- data$geo_id
draw_frame <- cbind(sample_id = seq_len(sample_count), draw_frame)
write.csv(draw_frame, file.path(output_dir, "posterior_draws.csv"), row.names = FALSE)

set.seed(seed + 9000L)
posterior_noise <- matrix(
  rnorm(sample_count * nrow(data), sd = rep(data$standard_error, each = sample_count)),
  nrow = sample_count
)
posterior_predictive <- joint_draws + posterior_noise
posterior_lower <- apply(posterior_predictive, 2, quantile, probs = 0.025, names = FALSE, type = 8)
posterior_upper <- apply(posterior_predictive, 2, quantile, probs = 0.975, names = FALSE, type = 8)
posterior_predictive_check <- list(
  role = "in-sample model check, not out-of-sample validation",
  observationCount = nrow(data),
  empirical95Coverage = mean(data$value >= posterior_lower & data$value <= posterior_upper),
  mean95IntervalWidth = mean(posterior_upper - posterior_lower),
  rmsePosteriorMeanToObserved = sqrt(mean((colMeans(joint_draws) - data$value)^2))
)

set.seed(seed - 1L)
W <- inla.graph2matrix(graph)
Q <- Diagonal(nrow(W), rowSums(W)) - W
component_count <- length(unique(data$component_id))
A <- Matrix(0, nrow = component_count, ncol = nrow(data), sparse = TRUE)
for (component in seq_len(component_count)) A[component, data$component_id == component] <- 1
constraints <- list(A = A, e = rep(0, component_count))
Q_scaled <- inla.scale.model(Q, constr = constraints)
A_normalized <- A / sqrt(rowSums(A))
Q_proper <- Q_scaled + crossprod(A_normalized)
structured_prior <- inla.qsample(
  sample_count,
  Q_proper,
  seed = seed - 1L,
  num.threads = "1:1"
)
for (component in seq_len(component_count)) {
  indices <- which(data$component_id == component)
  structured_prior[indices, ] <- sweep(
    structured_prior[indices, , drop = FALSE],
    2,
    colMeans(structured_prior[indices, , drop = FALSE])
  )
}
unstructured_prior <- matrix(rnorm(nrow(data) * sample_count), nrow = nrow(data))
prior_mu <- rnorm(sample_count, 0.5, 0.25)
prior_sigma <- abs(rnorm(sample_count, 0, 0.10))
prior_phi <- rbeta(sample_count, 0.5, 0.5)
prior_component_deviations <- matrix(0, nrow = nrow(data), ncol = sample_count)
for (component in 2:component_count) {
  deviation <- rnorm(sample_count, 0, 0.05)
  prior_component_deviations[data$component_id == component, ] <- matrix(
    deviation,
    nrow = sum(data$component_id == component),
    ncol = sample_count,
    byrow = TRUE
  )
}
latent_prior <- matrix(prior_mu, nrow = nrow(data), ncol = sample_count, byrow = TRUE) +
  prior_component_deviations +
  sweep(
    sweep(structured_prior, 2, sqrt(prior_phi), `*`) +
      sweep(unstructured_prior, 2, sqrt(1 - prior_phi), `*`),
    2,
    prior_sigma,
    `*`
  )
prior_noise <- matrix(
  rnorm(nrow(data) * sample_count, sd = rep(data$standard_error, sample_count)),
  nrow = nrow(data)
)
observed_prior <- latent_prior + prior_noise
prior_predictive_check <- list(
  status = "PREREGISTERED_PRIOR_CHECK",
  drawCount = sample_count,
  tractCount = nrow(data),
  method = paste(
    "Exact component-scaled constrained ICAR draws plus independent BYM2 draws,",
    "frozen hyperpriors, component deviations, and reported observation errors."
  ),
  latentQuantiles = quantiles(as.vector(latent_prior)),
  observedQuantiles = quantiles(as.vector(observed_prior)),
  latentOutsideUnitIntervalShare = mean(latent_prior < 0 | latent_prior > 1),
  observedOutsideUnitIntervalShare = mean(observed_prior < 0 | observed_prior > 1)
)
write_json(
  prior_predictive_check,
  file.path(output_dir, "prior_predictive.json"),
  auto_unbox = TRUE,
  pretty = TRUE,
  digits = 16
)

cv_rows <- list()
fold_rows <- list()
for (fold in sort(unique(data$fold))) {
  message("Fitting frozen geographic fold ", fold, "/", length(unique(data$fold)))
  heldout <- data$fold == fold
  training <- !heldout
  observed <- data$value
  observed[heldout] <- NA_real_
  fold_fit <- run_model(observed)
  fold_draws <- sample_predictors(fold_fit, sample_count, seed + fold)
  heldout_draws <- fold_draws[, heldout, drop = FALSE]
  heldout_se <- data$standard_error[heldout]
  heldout_y <- data$value[heldout]
  spatial_mean <- colMeans(heldout_draws)
  set.seed(seed + 1000L + fold)
  predictive_noise <- matrix(
    rnorm(sample_count * sum(heldout), sd = rep(heldout_se, each = sample_count)),
    nrow = sample_count
  )
  predictive_draws <- heldout_draws + predictive_noise
  spatial_lower <- apply(predictive_draws, 2, quantile, probs = 0.025, names = FALSE, type = 8)
  spatial_upper <- apply(predictive_draws, 2, quantile, probs = 0.975, names = FALSE, type = 8)
  spatial_log_density <- vapply(seq_len(sum(heldout)), function(column) {
    log_mean_exp(dnorm(
      heldout_y[[column]],
      mean = heldout_draws[, column],
      sd = heldout_se[[column]],
      log = TRUE
    ))
  }, numeric(1))

  observed_variance <- var(data$value[training])
  mean_sampling_variance <- mean(data$standard_error[training]^2)
  tau_squared <- max(0, observed_variance - mean_sampling_variance)
  marginal_variance <- tau_squared + data$standard_error[training]^2
  grand_mean <- weighted.mean(data$value[training], 1 / marginal_variance)
  baseline_mean <- rep(grand_mean, sum(heldout))
  baseline_sd <- sqrt(tau_squared + heldout_se^2)
  baseline_lower <- baseline_mean + qnorm(0.025) * baseline_sd
  baseline_upper <- baseline_mean + qnorm(0.975) * baseline_sd
  baseline_log_density <- dnorm(heldout_y, baseline_mean, baseline_sd, log = TRUE)

  spatial_rmse <- sqrt(mean((spatial_mean - heldout_y)^2))
  baseline_rmse <- sqrt(mean((baseline_mean - heldout_y)^2))
  fold_rows[[length(fold_rows) + 1]] <- data.frame(
    fold = fold,
    heldout_count = sum(heldout),
    spatial_rmse = spatial_rmse,
    baseline_rmse = baseline_rmse,
    rmse_difference = spatial_rmse - baseline_rmse,
    spatial_coverage_95 = mean(heldout_y >= spatial_lower & heldout_y <= spatial_upper),
    baseline_coverage_95 = mean(heldout_y >= baseline_lower & heldout_y <= baseline_upper),
    spatial_mean_interval_width = mean(spatial_upper - spatial_lower),
    baseline_mean_interval_width = mean(baseline_upper - baseline_lower),
    spatial_mean_log_density = mean(spatial_log_density),
    baseline_mean_log_density = mean(baseline_log_density),
    baseline_grand_mean = grand_mean,
    baseline_between_variance = tau_squared
  )
  cv_rows[[length(cv_rows) + 1]] <- data.frame(
    geo_id = data$geo_id[heldout],
    fold = fold,
    observed_value = heldout_y,
    standard_error = heldout_se,
    spatial_mean = spatial_mean,
    spatial_q025 = spatial_lower,
    spatial_q975 = spatial_upper,
    spatial_covered = heldout_y >= spatial_lower & heldout_y <= spatial_upper,
    spatial_log_density = spatial_log_density,
    baseline_mean = baseline_mean,
    baseline_q025 = baseline_lower,
    baseline_q975 = baseline_upper,
    baseline_covered = heldout_y >= baseline_lower & heldout_y <= baseline_upper,
    baseline_log_density = baseline_log_density
  )
  rm(fold_fit, fold_draws, heldout_draws, predictive_draws)
  gc(verbose = FALSE)
}

fold_metrics <- do.call(rbind, fold_rows)
cv_predictions <- do.call(rbind, cv_rows)
write.csv(fold_metrics, file.path(output_dir, "cv_fold_metrics.csv"), row.names = FALSE)
write.csv(cv_predictions, file.path(output_dir, "cv_predictions.csv"), row.names = FALSE)

rmse_differences <- fold_metrics$rmse_difference
mean_difference <- mean(rmse_differences)
difference_se <- sd(rmse_differences) / sqrt(nrow(fold_metrics))
difference_interval <- mean_difference + c(-1, 1) * qt(0.975, df = nrow(fold_metrics) - 1) * difference_se
claim <- if (difference_interval[[2]] < 0) {
  "SPATIAL_MODEL_LOWER_RMSE"
} else if (difference_interval[[1]] > 0) {
  "SPATIAL_MODEL_HIGHER_RMSE"
} else {
  "NO_DETECTED_RMSE_IMPROVEMENT"
}

validation <- list(
  schemaVersion = "1.0.0",
  status = "FROZEN_OUTER_FOLDS_EVALUATED_ONCE",
  target = prereg$validation$target,
  primaryMetric = prereg$validation$primaryMetric,
  comparator = prereg$validation$primaryComparator,
  foldCount = nrow(fold_metrics),
  observationCount = nrow(cv_predictions),
  result = claim,
  spatial = list(
    rmse = sqrt(mean((cv_predictions$spatial_mean - cv_predictions$observed_value)^2)),
    empirical95Coverage = mean(cv_predictions$spatial_covered),
    mean95IntervalWidth = mean(cv_predictions$spatial_q975 - cv_predictions$spatial_q025),
    meanLogPredictiveDensity = mean(cv_predictions$spatial_log_density)
  ),
  independentEmpiricalBayes = list(
    rmse = sqrt(mean((cv_predictions$baseline_mean - cv_predictions$observed_value)^2)),
    empirical95Coverage = mean(cv_predictions$baseline_covered),
    mean95IntervalWidth = mean(cv_predictions$baseline_q975 - cv_predictions$baseline_q025),
    meanLogPredictiveDensity = mean(cv_predictions$baseline_log_density)
  ),
  foldLevelRmseDifference = list(
    definition = "spatial RMSE minus independent-EB RMSE",
    mean = mean_difference,
    standardError = difference_se,
    interval95 = difference_interval,
    degreesOfFreedom = nrow(fold_metrics) - 1,
    method = prereg$validation$rmseDifferenceInterval
  ),
  foldMetrics = lapply(seq_len(nrow(fold_metrics)), function(index) {
    as.list(fold_metrics[index, , drop = FALSE])
  }),
  nullResultPolicy = prereg$validation$nullResultPolicy,
  latentCoverageBoundary = prereg$validation$latentCoverageBoundary
)
write_json(
  validation,
  file.path(output_dir, "validation.json"),
  auto_unbox = TRUE,
  pretty = TRUE,
  digits = 16
)

diagnostics <- list(
  schemaVersion = "1.0.0",
  status = "PASSED",
  engine = paste0("R-INLA ", as.character(packageVersion("INLA"))),
  rVersion = R.version.string,
  inputManifestDigest = input_manifest$inputManifestDigest,
  finiteMarginalCount = nrow(full_fit$summary.fitted.values),
  expectedMarginalCount = nrow(data),
  jointPosteriorSampleCount = nrow(joint_draws),
  deterministicReplay = list(
    maximumAbsolutePosteriorMeanDifference = replay_delta,
    tolerance = replay_tolerance,
    passed = replay_delta <= replay_tolerance
  ),
  posteriorPredictive = posterior_predictive_check,
  fixedEffects = frame_records(full_fit$summary.fixed),
  hyperparameters = frame_records(full_fit$summary.hyperpar),
  rawComparisonBoundary = paste(
    "The Claim Auditor continues to test raw published estimates under its",
    "stated provisional independence assumption. This posterior is separate model-dependent context."
  )
)
write_json(
  diagnostics,
  file.path(output_dir, "diagnostics.json"),
  auto_unbox = TRUE,
  pretty = TRUE,
  digits = 16
)

message("Spatial fit and frozen validation completed: ", claim)
