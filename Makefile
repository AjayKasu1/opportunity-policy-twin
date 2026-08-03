SYSTEM_PYTHON ?= python3
VENV_DIR ?= .venv
PYTHON ?= $(VENV_DIR)/bin/python
INSTALL_STAMP = $(VENV_DIR)/.opportunity-data-installed
SPATIAL_VENV_DIR ?= .venv-spatial
SPATIAL_PYTHON ?= $(SPATIAL_VENV_DIR)/bin/python
SPATIAL_INSTALL_STAMP = $(SPATIAL_VENV_DIR)/.opportunity-spatial-installed
RAW_DIR ?= platform/data/raw
WAREHOUSE_DIR ?= platform/data/warehouse
SYNTHETIC_DIR ?= platform/data/synthetic
D1_DIR ?= platform/data/d1
SPATIAL_DATA_DIR ?= platform/data/spatial
SPATIAL_CACHE_DIR ?= /tmp/opportunity-spatial-cache
SPATIAL_R_LIB ?= .r-spatial
RSCRIPT ?= Rscript
PLATFORM_ENV = PYTHONPATH=platform

.PHONY: all install spatial-install spatial-r-install spatial-r-check platform-download platform-warehouse platform-synthetic platform-index platform-schema platform-catalog platform-evals platform-test platform-smoke research-agent-contract-test spatial-download spatial-freeze spatial-export spatial-fit spatial-test d1-export d1-local

all: platform-download platform-warehouse platform-synthetic platform-index platform-schema platform-evals platform-catalog platform-test

install: $(INSTALL_STAMP)

$(INSTALL_STAMP): platform/requirements.txt
	$(SYSTEM_PYTHON) -m venv $(VENV_DIR)
	$(VENV_DIR)/bin/python -m pip install --disable-pip-version-check -r platform/requirements.txt
	touch $(INSTALL_STAMP)

spatial-install: $(SPATIAL_INSTALL_STAMP)

$(SPATIAL_INSTALL_STAMP): platform/requirements.txt platform/spatial-requirements.txt
	$(SYSTEM_PYTHON) -m venv $(SPATIAL_VENV_DIR)
	$(SPATIAL_VENV_DIR)/bin/python -m pip install --disable-pip-version-check -r platform/spatial-requirements.txt
	touch $(SPATIAL_INSTALL_STAMP)

spatial-r-install:
	$(RSCRIPT) scripts/install_spatial_r.R $(CURDIR) $(SPATIAL_R_LIB)

spatial-r-check:
	R_LIBS_USER=$(SPATIAL_R_LIB) $(RSCRIPT) scripts/install_spatial_r.R $(CURDIR) $(SPATIAL_R_LIB)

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
		--claim-output platform/contracts/claim_spec.schema.json \
		--research-plan-output platform/contracts/research_plan_spec.schema.json \
		--research-receipt-output platform/contracts/research_receipt.schema.json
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

research-agent-contract-test: | install
	$(PLATFORM_ENV) $(PYTHON) -m unittest discover -s platform/tests -p "test_research_agent_contract.py"

platform-smoke: platform-test
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data build \
		--outcomes platform/tests/fixtures/tract_outcomes_fixture.csv \
		--database /tmp/opportunity-platform-smoke.duckdb \
		--parquet-dir /tmp/opportunity-platform-smoke-parquet \
		--registry /tmp/opportunity-platform-smoke-registry.json

spatial-download: platform-download

spatial-freeze: spatial-download | spatial-install
	$(PLATFORM_ENV) $(SPATIAL_PYTHON) -m opportunity_data.spatial_cli graph \
		--tracts public/data/ma_opportunity_tracts.json \
		--boundaries $(RAW_DIR)/tl_2010_25_tract10.zip \
		--preregistration platform/spatial/preregistration.json \
		--graph-output platform/spatial/adjacency.json \
		--fold-output platform/spatial/folds.json

spatial-export: platform-warehouse | spatial-install
	$(PLATFORM_ENV) $(SPATIAL_PYTHON) -m opportunity_data.spatial_cli inla-export \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--graph platform/spatial/adjacency.json \
		--folds platform/spatial/folds.json \
		--data-output $(SPATIAL_DATA_DIR)/ma_input.csv \
		--graph-output $(SPATIAL_DATA_DIR)/ma_adjacency.graph \
		--manifest-output $(SPATIAL_DATA_DIR)/input_manifest.json

spatial-fit: spatial-export spatial-r-check
	R_LIBS_USER=$(SPATIAL_R_LIB) $(RSCRIPT) platform/spatial/fit_bym2.R \
		$(SPATIAL_DATA_DIR)/ma_input.csv \
		$(SPATIAL_DATA_DIR)/ma_adjacency.graph \
		platform/spatial/preregistration.json \
		$(SPATIAL_DATA_DIR)/input_manifest.json \
		$(SPATIAL_DATA_DIR)/run \
		512
	$(PLATFORM_ENV) $(SPATIAL_PYTHON) -m opportunity_data.spatial_cli artifact \
		--run-dir $(SPATIAL_DATA_DIR)/run \
		--preregistration platform/spatial/preregistration.json \
		--graph platform/spatial/adjacency.json \
		--input-manifest $(SPATIAL_DATA_DIR)/input_manifest.json \
		--output public/data/ma_spatial_posterior.json

spatial-test: | spatial-install
	$(PLATFORM_ENV) $(SPATIAL_PYTHON) -m unittest discover -s platform/spatial/tests -p "test_*.py"

d1-export: | install
	$(PLATFORM_ENV) $(PYTHON) -m opportunity_data d1-export \
		--database $(WAREHOUSE_DIR)/opportunity.duckdb \
		--output $(D1_DIR)/opportunity.sql

d1-local: d1-export
	WRANGLER_LOG_PATH=.wrangler/wrangler.log npx wrangler d1 migrations apply DB --local
	WRANGLER_LOG_PATH=.wrangler/wrangler.log npx wrangler d1 execute DB --local --file $(D1_DIR)/opportunity.sql
