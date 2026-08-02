#!/usr/bin/env Rscript

args <- commandArgs(trailingOnly = TRUE)
repo_root <- if (length(args) >= 1) normalizePath(args[[1]], mustWork = TRUE) else getwd()
library_dir <- if (length(args) >= 2) args[[2]] else file.path(repo_root, ".r-spatial")
lock_path <- file.path(repo_root, "platform", "spatial", "r-package-lock.json")

dir.create(library_dir, recursive = TRUE, showWarnings = FALSE)
.libPaths(c(normalizePath(library_dir), .libPaths()))

lock_lines <- readLines(lock_path, warn = FALSE)
locked_value <- function(name) {
  line <- grep(sprintf('"%s"[[:space:]]*:', name), lock_lines, value = TRUE)
  if (length(line) != 1) stop("Could not read ", name, " from ", lock_path)
  sub('.*:[[:space:]]*"([^"]+)".*', '\\1', line)
}
bootstrap_jsonlite_version <- locked_value("jsonlite")
bootstrap_binary_base <- locked_value("cranBinaryBase")
if (!requireNamespace("jsonlite", quietly = TRUE)) {
  install.packages(
    sprintf(
      "%s/jsonlite_%s.tgz",
      bootstrap_binary_base,
      bootstrap_jsonlite_version
    ),
    repos = NULL,
    lib = library_dir,
    type = "binary"
  )
}
lock <- jsonlite::fromJSON(lock_path, simplifyVector = TRUE)
if (!identical(unname(lock$packages[["jsonlite"]]), bootstrap_jsonlite_version) ||
    !identical(lock$cranBinaryBase, bootstrap_binary_base)) {
  stop("Bootstrap package metadata differs from parsed lock metadata")
}

if (Sys.info()[["sysname"]] != "Darwin" || R.version$arch != "aarch64" ||
    !startsWith(as.character(getRversion()), "4.2")) {
  stop(
    "The committed binary lock currently supports macOS arm64 with R 4.2. ",
    "Use a matching runtime or add a separately frozen platform lock before fitting."
  )
}

install_order <- c(
  "Matrix", "iterators", "foreach", "sp", "cli", "rlang", "lifecycle",
  "SparseM", "MatrixModels", "mnormt", "numDeriv", "quantreg", "sn", "INLA"
)

installed_version <- function(package) {
  if (!requireNamespace(package, quietly = TRUE, lib.loc = library_dir)) return(NA_character_)
  as.character(packageVersion(package, lib.loc = library_dir))
}

for (package in install_order) {
  expected <- unname(lock$packages[[package]])
  if (identical(installed_version(package), expected)) next
  if (package == "INLA") {
    url <- lock$inlaBinary
  } else {
    url <- sprintf("%s/%s_%s.tgz", lock$cranBinaryBase, package, expected)
  }
  message("Installing ", package, " ", expected)
  install.packages(url, repos = NULL, lib = library_dir, type = "binary")
  actual <- installed_version(package)
  if (!identical(actual, expected)) {
    stop("Package version mismatch for ", package, ": expected ", expected, ", found ", actual)
  }
}

for (package in names(lock$packages)) {
  actual <- if (package == "jsonlite") {
    as.character(packageVersion(package, lib.loc = library_dir))
  } else {
    installed_version(package)
  }
  expected <- unname(lock$packages[[package]])
  if (!identical(actual, expected)) {
    stop("Package lock verification failed for ", package, ": expected ", expected, ", found ", actual)
  }
}

message("Spatial R environment matches ", lock_path)
