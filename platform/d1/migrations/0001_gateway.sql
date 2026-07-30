PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sources (
  source_id INTEGER PRIMARY KEY,
  source_name TEXT NOT NULL UNIQUE,
  source_url TEXT NOT NULL,
  vintage TEXT NOT NULL,
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256) = 64
    AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  source_rows INTEGER NOT NULL CHECK (source_rows >= 0),
  source_columns INTEGER NOT NULL CHECK (source_columns >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS variables (
  variable_id INTEGER PRIMARY KEY,
  source_variable TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL,
  outcome_label TEXT NOT NULL,
  race TEXT NOT NULL,
  sex TEXT NOT NULL,
  parent_percentile INTEGER NOT NULL CHECK (
    parent_percentile BETWEEN 1 AND 100
  ),
  transform TEXT NOT NULL,
  description TEXT NOT NULL,
  source_id INTEGER NOT NULL REFERENCES sources(source_id),
  UNIQUE (outcome, race, sex, parent_percentile)
) STRICT;

CREATE TABLE IF NOT EXISTS estimates (
  variable_id INTEGER NOT NULL REFERENCES variables(variable_id),
  geo_id TEXT NOT NULL CHECK (
    length(geo_id) = 11
    AND geo_id NOT GLOB '*[^0-9]*'
  ),
  state_fips TEXT NOT NULL CHECK (
    length(state_fips) = 2
    AND state_fips NOT GLOB '*[^0-9]*'
  ),
  county_fips TEXT NOT NULL CHECK (
    length(county_fips) = 5
    AND county_fips NOT GLOB '*[^0-9]*'
  ),
  value REAL NOT NULL,
  standard_error REAL NOT NULL CHECK (standard_error >= 0),
  cell_count REAL NOT NULL CHECK (cell_count >= 50),
  published_reliability INTEGER CHECK (
    published_reliability IS NULL
    OR published_reliability IN (0, 1)
  ),
  PRIMARY KEY (variable_id, geo_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS build_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS est_lookup
  ON estimates (
    variable_id, state_fips, geo_id, county_fips,
    value, standard_error, cell_count, published_reliability
  );

CREATE INDEX IF NOT EXISTS est_lookup_county
  ON estimates (
    variable_id, county_fips, geo_id, state_fips,
    value, standard_error, cell_count, published_reliability
  );

CREATE INDEX IF NOT EXISTS est_ranking
  ON estimates (variable_id, state_fips, value DESC, geo_id);
