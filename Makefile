# AstroCaption developer entry points. See CLAUDE.md.
SHELL := /bin/bash
.DEFAULT_GOAL := help

VENV      := backend/.venv
PY        := $(VENV)/bin/python
NPM       := npm --prefix frontend
# The frontend install's target: the hash of what was installed, written after `npm ci` (#295).
NODE_MODULES := frontend/node_modules/.install-stamp
# True when the `make dev-service` systemd unit is serving (false where systemd is absent).
# /run/systemd/system exists only under a booted systemd; devcontainer images ship a `systemctl`
# shim that answers success for any unit, which would refuse `make install` in every Codespace.
# The unit's own `make dev` (systemd gives its processes the unit's INVOCATION_ID) has no Vite
# serving yet, so npm ci is safe there and a restart would kill the start itself (#247).
DEV_UNIT_ACTIVE := [ -d /run/systemd/system ] && systemctl is-active --quiet astrocaption-dev \
  && [ "$$INVOCATION_ID" != "$$(systemctl show astrocaption-dev -p InvocationID --value)" ]

.PHONY: help install force-reinstall lock audit runtime-eol ai-prices ai-prices-check record-ai-fixtures ai-stream-fixtures dev dev-backend dev-frontend dev-service dev-service-remove test test-backend test-frontend lint lint-backend lint-frontend format build up reset-password reset-password-dev placement-vectors render-vectors names-vectors sky-vectors sky-vectors-lock safari-probe tile-measure names-catalog objects-catalog collections-catalog fonts record-fixtures favicons e2e-fixture e2e clean

help:
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

install: $(VENV)/.installed $(NODE_MODULES) ## Create the backend venv and install frontend packages

# The venv installs the pinned, hashed requirements-dev.txt (what CI and the image's runtime
# half install too), then the app itself without re-resolving. `make lock` writes the pins.
$(VENV)/.installed: backend/requirements-dev.txt backend/pyproject.toml
	test -d $(VENV) || python3 -m venv $(VENV)
	$(VENV)/bin/pip install --quiet --upgrade pip
	$(VENV)/bin/pip install --quiet --require-hashes -r backend/requirements-dev.txt
	$(VENV)/bin/pip install --quiet --no-deps -e backend
	touch $@

# uv resolves once for every platform and Python >= requires-python (--universal) so the same
# file is correct on WSL, CI, the image and a Mac; the header names this target. Without
# UPGRADE=1, pins already in the file are kept and only new or conflicting ones move.
LOCK := $(abspath $(VENV))/bin/uv pip compile --quiet --universal --generate-hashes \
  --custom-compile-command "make lock" $(if $(UPGRADE),--upgrade,)

lock: $(VENV)/.installed ## Re-pin backend/requirements.txt and requirements-dev.txt from pyproject.toml (UPGRADE=1 moves every pin to its latest)
	cd backend && $(LOCK) -o requirements.txt pyproject.toml
	cd backend && $(LOCK) --extra dev --constraint requirements.txt -o requirements-dev.txt pyproject.toml

# Advisories `make audit` passes over, each with the day it was added and its issue. One goes
# here only when no fixed version exists and the app does not use the affected code, so that
# a red audit means something new. backend/tests/test_audit_ignore.py fails once the pin it
# was written for has moved, which is when the entry has to go.
#   GHSA-rr9w-vmjp-9cg9  2026-12-31  #387  Pillow <= 13.0.0, ImageMath division; no fix
#                                          released, and the app never calls ImageMath.
AUDIT_IGNORE := GHSA-rr9w-vmjp-9cg9

audit: $(VENV)/.installed ## Known vulnerabilities in the pinned backend requirements and the frontend lockfile (network)
	@# Both halves always run, and either one fails the target (#502): an advisory with no fix
	@# on one side must not keep the other from being looked at.
	@failed=0; \
	(cd backend && .venv/bin/pip-audit --require-hashes --disable-pip --progress-spinner off -r requirements-dev.txt $(AUDIT_IGNORE:%=--ignore-vuln %)) || failed=1; \
	$(NPM) audit || failed=1; \
	exit $$failed

runtime-eol: $(VENV)/.installed ## Fail when the image's Node or Python is within 180 days of its end of life (network; audit.yml runs it weekly)
	cd backend && .venv/bin/python scripts/check_runtime_eol.py

ai-prices: $(VENV)/.installed ## Rebuild backend/app/ai/prices.json from Anthropic's pricing page (network); ALLOW_REMOVED=1 lets it drop a model or a price tier the page no longer lists
	cd backend && .venv/bin/python -m scripts.build_ai_prices $(if $(ALLOW_REMOVED),--allow-removed)

ai-prices-check: $(VENV)/.installed ## Fail when Anthropic's pricing page and backend/app/ai/prices.json differ (network; audit.yml runs it weekly)
	cd backend && .venv/bin/python -m scripts.build_ai_prices --check

# What `npm ci` would install, as a hash: the lockfile without the project's own version (a
# release bump changes nothing in node_modules) plus package.json's dependency ranges and
# overrides (so an edit there that the lockfile does not carry still reaches `npm ci`, which
# refuses it, as it would in CI).
NODE_MODULES_HASH := node -e 'const fs = require("fs"), read = (f) => JSON.parse(fs.readFileSync(f)); \
  const lock = read("frontend/package-lock.json"), pkg = read("frontend/package.json"); \
  delete lock.version; delete lock.packages[""].version; \
  const asked = [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.peerDependencies, pkg.overrides]; \
  process.stdout.write(require("crypto").createHash("sha256").update(JSON.stringify([lock, asked])).digest("hex"))'

# make sees package.json or the lockfile as newer after any branch switch or pull that rewrites
# them, whatever changed. The recipe therefore compares the hash above with the one this rule
# recorded after its last `npm ci` (the target itself; `npm ci` removes it with the directory,
# so an interrupted install leaves none) and does nothing when they agree (#295). Two things
# overrule an agreeing hash: npm's own node_modules/.package-lock.json being newer than the
# stamp, which means npm changed the tree since (`npm install <pkg>` by hand, then the files put
# back), and FORCE=1, which always reinstalls.
#
# `npm ci` wipes node_modules, including Vite's pre-bundle cache (node_modules/.vite/deps).
# A Vite that is already serving keeps handing out the old bundle hashes and every React
# import answers 504 "Outdated Optimize Dep" (issue #61). Refuse while the dev unit runs,
# unless FORCE=1, in which case the unit is restarted afterwards.
$(NODE_MODULES): frontend/package.json frontend/package-lock.json $(if $(filter 1,$(FORCE)),force-reinstall)
	@set -e; want=$$($(NODE_MODULES_HASH)); \
	if [ "$(FORCE)" != "1" ] && [ "$$want" = "$$(cat $@ 2>/dev/null)" ] \
	  && [ ! frontend/node_modules/.package-lock.json -nt $@ ]; then touch $@; exit 0; fi; \
	if $(DEV_UNIT_ACTIVE) && [ "$(FORCE)" != "1" ]; then \
	  echo "error: astrocaption-dev is running; npm ci would break its Vite instance." >&2; \
	  echo "       Stop it first (sudo systemctl stop astrocaption-dev) or run: make install FORCE=1  (restarts the unit afterwards)" >&2; \
	  exit 1; \
	fi; \
	echo "$(NPM) ci --no-audit --no-fund"; \
	$(NPM) ci --no-audit --no-fund; \
	printf '%s' "$$want" > $@; \
	if $(DEV_UNIT_ACTIVE); then echo "restarting astrocaption-dev (node_modules were replaced)"; sudo systemctl restart astrocaption-dev; fi

force-reinstall:

dev: install ## Backend on :8000 (uvicorn --reload) + Vite on :5173 with proxy
	$(MAKE) -j2 dev-backend dev-frontend

dev-backend:
	cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000

dev-frontend:
	$(NPM) run dev

# `make dev` at boot, for Linux/WSL hosts with systemd. Generated from this checkout and user.
define DEV_SERVICE_UNIT
[Unit]
Description=AstroCaption dev servers (uvicorn :8000 + vite :5173) in $(CURDIR)
After=network.target

[Service]
User=$(shell id -un)
WorkingDirectory=$(CURDIR)
Environment=HOME=$(HOME)
Environment=PATH=$(HOME)/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/make dev
Restart=always
RestartSec=3
KillMode=control-group

[Install]
WantedBy=multi-user.target
endef
export DEV_SERVICE_UNIT

dev-service: install ## Run `make dev` at boot via systemd (Linux/WSL with systemd; uses sudo)
	@printf '%s\n' "$$DEV_SERVICE_UNIT" | sudo tee /etc/systemd/system/astrocaption-dev.service >/dev/null
	sudo systemctl daemon-reload
	sudo systemctl enable --now astrocaption-dev
	@echo "astrocaption-dev is enabled. Logs: journalctl -u astrocaption-dev -f"
	@echo "Stop it before running make dev by hand: sudo systemctl stop astrocaption-dev"

dev-service-remove: ## Disable and remove the boot service
	-sudo systemctl disable --now astrocaption-dev
	sudo rm -f /etc/systemd/system/astrocaption-dev.service
	sudo systemctl daemon-reload

test: test-backend test-frontend ## pytest + vitest

test-backend: $(VENV)/.installed
	cd backend && .venv/bin/pytest -q

test-frontend: $(NODE_MODULES)
	$(NPM) test --silent
	$(NPM) run test:fakes --silent

lint: lint-backend lint-frontend ## ruff + mypy + eslint + tsc --noEmit

lint-backend: $(VENV)/.installed
	cd backend && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/mypy

lint-frontend: $(NODE_MODULES)
	$(NPM) run lint --silent

format: $(VENV)/.installed ## Apply ruff formatting
	cd backend && .venv/bin/ruff format . && .venv/bin/ruff check --fix .

build: ## docker build -t astrocaption:local .
	docker build -f docker/Dockerfile -t astrocaption:local .
	docker image ls astrocaption:local

up: ## docker compose up --build (uses ./data as the volume)
	docker compose up --build

reset-password: ## Choose a new owner password inside the running container (docs/LOCKOUT.md)
	docker compose exec app python -m app.cli reset-password

reset-password-dev: $(VENV)/.installed ## Choose a new owner password on this checkout (make dev installs)
	cd backend && .venv/bin/python -m app.cli reset-password

placement-vectors: $(VENV)/.installed ## Regenerate tests/fixtures/placement/*.json from the Python placer
	cd backend && .venv/bin/python scripts/make_placement_vectors.py

render-vectors: $(VENV)/.installed ## Regenerate tests/fixtures/render/vectors.json and frontend/src/editor/probe-strings.json from render.py (the canvas parity contract)
	cd backend && .venv/bin/python scripts/make_render_vectors.py

safari-probe: $(VENV)/.installed ## Write a self-contained page that measures the render contract's strings in any browser (#72); OUT=path, default frontend/dist/safari-probe.html
	cd backend && .venv/bin/python scripts/make_safari_probe.py $(if $(OUT),$(abspath $(OUT)))

names-vectors: $(VENV)/.installed ## Regenerate tests/fixtures/names/vectors.json from models.py (name ranking + alias line, pins the TypeScript port)
	cd backend && .venv/bin/python scripts/make_names_vectors.py

# The generator's tools are its own (#452): astropy and everything it brings are pinned with
# hashes in backend/tools/sky-vectors.txt and installed, hash-checked, into a venv of their own
# (backend/tools/.venv, ignored by git) on the Python named here. `uv pip sync` makes that venv
# exactly the pins on every run. Not covered by `make audit`: the tool runs by hand, on the dev
# host, on no input but its own script, and a re-pin to quiet an advisory could move the
# reference's last digits (newer Earth-rotation predictions).
SKY_PYTHON := 3.14
SKY_VENV := backend/tools/.venv
UV := $(abspath $(VENV))/bin/uv

sky-vectors: $(VENV)/.installed ## Regenerate tests/fixtures/sky/vectors.json (what frontend/src/sky.ts is pinned against, #444) with astropy, installed hash-checked from backend/tools/sky-vectors.txt into a venv of its own (network); never a project dependency
	$(UV) venv --quiet --allow-existing --python $(SKY_PYTHON) $(SKY_VENV)
	$(UV) pip sync --quiet --require-hashes --python $(SKY_VENV)/bin/python backend/tools/sky-vectors.txt
	$(SKY_VENV)/bin/python backend/scripts/make_sky_vectors.py

sky-vectors-lock: $(VENV)/.installed ## Re-pin backend/tools/sky-vectors.txt from sky-vectors.in (UPGRADE=1 moves every pin to its latest); then run make sky-vectors and read the fixture's diff
	cd backend && $(UV) pip compile --quiet --universal --generate-hashes --python-version $(SKY_PYTHON) \
	  --custom-compile-command "make sky-vectors-lock" $(if $(UPGRADE),--upgrade,) -o tools/sky-vectors.txt tools/sky-vectors.in

tile-measure: $(VENV)/.installed ## Compare tile formats and qualities on real images (#303): IMAGES="a.jpg b.jpg" OUT=dir; reads the images, writes a table and crops under OUT
	@test -n "$(IMAGES)" -a -n "$(OUT)" || { echo 'usage: make tile-measure IMAGES="a.jpg b.jpg" OUT=dir'; exit 2; }
	cd backend && .venv/bin/python -m scripts.measure_tiles --out "$(abspath $(OUT))" $(abspath $(IMAGES))

names-catalog: $(VENV)/.installed ## Rebuild backend/app/catalog/names.json from OpenNGC (network)
	cd backend && .venv/bin/python -m scripts.build_names_catalog

objects-catalog: $(VENV)/.installed ## Rebuild backend/app/catalog/objects.json from five CDS VizieR tables (network)
	cd backend && .venv/bin/python scripts/build_objects_catalog.py

collections-catalog: $(VENV)/.installed ## Rebuild backend/app/catalog/collections.json (the Catalogues section's entry lists) from OpenNGC, two CDS tables and objects.json (network)
	cd backend && .venv/bin/python -m scripts.build_collections_catalog

check-version: $(VENV)/.installed ## Check that TAG matches the version files (incl. the lockfile): make check-version TAG=v0.1.0
	@test -n "$(TAG)" || { echo "usage: make check-version TAG=v0.1.0"; exit 2; }
	cd backend && .venv/bin/python scripts/check_release_version.py "$(TAG)"

fonts: $(VENV)/.installed ## Refresh fonts/*.ttf and fonts/LICENSES from Google Fonts (network)
	cd backend && .venv/bin/python scripts/fetch_fonts.py

favicons: $(VENV)/.installed ## Regenerate frontend/public/ icons from frontend/icon/icon-source.png
	cd backend && .venv/bin/python scripts/make_favicons.py

screenshots: install ## Regenerate docs/screenshots/*.png from the e2e Orion fixture (built frontend + fake nova + fake Anthropic, no network)
	$(NPM) run build
	cd frontend && npx playwright install chromium
	E2E_START_APP=1 E2E_SCREENSHOTS=1 $(NPM) run e2e -- screenshots.spec.ts

e2e-fixture: $(VENV)/.installed ## Regenerate frontend/e2e/fixtures/field.jpg (3000×2250, matches the nova fixtures)
	cd backend && .venv/bin/python scripts/make_e2e_fixture.py

record-fixtures: $(VENV)/.installed ## Record nova fixtures from a real solve: make record-fixtures IMAGE=path.jpg [OUT=backend/tests/fixtures/nova-narrow]
	@test -n "$(IMAGE)" || { echo "usage: make record-fixtures IMAGE=path/to/image.jpg [OUT=dir]"; exit 2; }
	cd backend && .venv/bin/python scripts/record_nova_fixtures.py "$(abspath $(IMAGE))" $(if $(OUT),"$(abspath $(OUT))",)

ai-stream-fixtures: $(VENV)/.installed ## Rebuild backend/tests/fixtures/ai/stream-overview-*.sse (what the browser suite's fake Anthropic serves) from the recorded answers
	cd backend && .venv/bin/python -m scripts.make_ai_stream_fixtures

record-ai-fixtures: $(VENV)/.installed ## Record real Claude answers into backend/tests/fixtures/ai/ (network, spends on the key in ANTHROPIC_API_KEY): make record-ai-fixtures DATA=data IMAGE=<image id> [OUT=dir]
	@test -n "$(DATA)" -a -n "$(IMAGE)" || { echo "usage: make record-ai-fixtures DATA=<data dir> IMAGE=<image id> [OUT=dir]"; exit 2; }
	cd backend && .venv/bin/python -m scripts.record_ai_fixtures "$(abspath $(DATA))" "$(IMAGE)" $(if $(OUT),"$(abspath $(OUT))",)

e2e: install ## Browser smoke test: built frontend + uvicorn on a scratch data dir + a fake nova + a fake Anthropic + the Vite dev proxy
	$(NPM) run build
	cd frontend && npx playwright install chromium
	E2E_START_APP=1 E2E_DEV_PROXY=1 $(NPM) run e2e

clean: ## Remove build artefacts (keeps data/)
	rm -rf backend/static frontend/dist backend/.pytest_cache backend/.mypy_cache backend/.ruff_cache
