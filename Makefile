SYSTEM_PYTHON ?= python3
VENV_DIR ?= .venv
PYTHON ?= $(VENV_DIR)/bin/python
INSTALL_STAMP = $(VENV_DIR)/.opportunity-data-installed
RAW_DIR ?= platform/data/raw
WAREHOUSE_DIR ?= platform/data/warehouse
SYNTHETIC_DIR ?= platform/data/synthetic
D1_DIR ?= platform/data/d1
PLATFORM_ENV = PYTHONPATH=platform

.PHONY: all install platform-download platform-warehouse platform-synthetic platform-index platform-schema platform-catalog platform-evals platform-test platform-smoke d1-export d1-local

all: platform-download platform-warehouse platform-synthetic platform-index platform-schema platform-evals platform-catalog platform-test

install: $(INSTALL_STAMP)

$(INSTALL_STAMP): platform/requirements.txt
	$(SYSTEM_PYTHON) -m venv $(VENV_DIR)
	$(VENV_DIR)/bin/python -m pip install --disable-pip-version-check -r platform/requirements.txt
	touch $(INSTALL_STAMP)

platform-download platform-warehouse platform-synthetic platform-index platform-schema platform-catalog platform-evals platform-test: | install

platform-download:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data download --manifest platform/registry/sources.json --raw-dir $(RAW_DIR)

platform-warehouse:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data build \
		--outcomes $(RAW_DIR)/tract_outcomes_simple.csv \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--parquet-dir $(WAREHOUSE_DIR)/parquet \
		--registry platform/registry/variables.json

platform-synthetic:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data synthetic \
		--output $(SYNTHETIC_DIR)/synthetic_program_microdata.parquet \
		--rows 10000 \
		--seed 20260728

platform-index:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data search \
		--registry platform/registry/variables.json \
		--question "upward mobility for children who grew up poor" \
		--limit 1 \
		--index-output $(WAREHOUSE_DIR)/metadata_vectors.parquet

platform-schema:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data schema \
		--output platform/contracts/query_spec.schema.json \
		--claim-output platform/contracts/claim_spec.schema.json
	node scripts/generate-claim-compiler-schema.mjs

platform-catalog:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data catalog \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--registry platform/registry/variables.json \
		--output public/data/research_catalog.json

platform-evals:
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data eval \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--registry platform/registry/variables.json \
		--output platform/evals/results.json

platform-test:
	$(PLATFORM_ENV) $(PYTHON) -m unittest discover -s platform/tests -p "test_*.py"

platform-smoke: platform-test
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data build \
		--outcomes platform/tests/fixtures/tract_outcomes_fixture.csv \
		--database /tmp/opportunity-platform-smoke.duckdb \
		--parquet-dir /tmp/opportunity-platform-smoke-parquet \
		--registry /tmp/opportunity-platform-smoke-registry.json

d1-export: | install
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data d1-export \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--output $(D1_DIR)/opportunity.sql

d1-local: d1-export
	WRANGLER_LOG_PATH=.wrangler/wrangler.log npx wrangler d1 migrations apply DB --local
	WRANGLER_LOG_PATH=.wrangler/wrangler.log npx wrangler d1 execute DB --local --file $(D1_DIR)/opportunity.sql
