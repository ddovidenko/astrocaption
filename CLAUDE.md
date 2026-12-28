# CLAUDE.md

Self-hosted web app that plate-solves a finished astrophoto JPG and lets the owner build
legible, editable annotations on top of it. Full product/tech spec lives in `docs/SPEC.md`;
read it before starting any feature. This file is the short version: how we work.

## Project shape

```
backend/      FastAPI + SQLite. Solving, catalog fetch, final full-res render (Pillow).
frontend/     React + TypeScript + Vite. Canvas editor (Konva). Built into backend/static at image build.
fonts/        Bundled open-licence TTFs. Same files are used by browser (CSS @font-face) and Pillow.
docker/       Dockerfile (multi-stage), entrypoint.
compose.yml   Self-hoster entry point (repo root, mounts ./data).
docs/         SPEC.md, INSTALL.md, LOCKOUT.md, ARCHITECTURE.md, RELEASING.md, screenshots/ (make screenshots)
data/         (runtime, volume-mounted) sqlite db, uploads, renders, config. Never committed.
```

## Commands

```
make install      # backend venv (backend/.venv) from the pinned backend/requirements-dev.txt + frontend node_modules; run by make dev/test/lint as needed
make lock         # re-pin backend/requirements.txt (image) and requirements-dev.txt (venv, CI) from pyproject.toml with uv; UPGRADE=1 moves every pin to its latest. Run it after editing pyproject deps: tests/test_lockfiles.py fails while the pins are stale
make audit        # pip-audit over the pinned backend requirements + npm audit (network); audit.yml runs it weekly and fails loudly
make runtime-eol  # fails when the Node or Python in docker/Dockerfile is within 180 days of end of life (endoflife.date, network); Dependabot ignores Node majors, so this is the reminder; a step of its own in audit.yml
make ai-prices    # rebuild backend/app/ai/prices.json (what Claude costs, for the AI overview budget, #385) from Anthropic's pricing page (network); refuses to drop a model or a price tier the page lost unless ALLOW_REMOVED=1
make ai-prices-check   # fails when that page and the shipped table differ (network); a step of its own in audit.yml; fix with make ai-prices, a PR and a release
make dev          # backend on :8000 (uvicorn --reload) + vite on :5173 with proxy
make dev-service  # the same at boot, as a systemd unit (Linux/WSL); stop it before running make dev by hand
make test         # pytest + vitest + the checks of the browser suite's fake Anthropic (npm run test:fakes)
make lint         # ruff + mypy + eslint + tsc --noEmit
make build        # docker build -t astrocaption:local .
make up           # docker compose up (uses ./data as volume)
make reset-password   # in the compose container; see docs/LOCKOUT.md
make reset-password-dev   # the same on a make dev checkout
make placement-vectors   # regenerate tests/fixtures/placement/*.json from the Python placer
make render-vectors      # regenerate tests/fixtures/render/vectors.json from render.py (text boxes, ascents, leaders, anchors) and frontend/src/editor/probe-strings.json (the editor's load-time measurement check)
make names-vectors       # regenerate tests/fixtures/names/vectors.json from models.py (name ranking + alias line)
make sky-vectors         # regenerate tests/fixtures/sky/vectors.json (what frontend/src/sky.ts is pinned against, #444) with astropy, installed hash-checked from backend/tools/sky-vectors.txt into a venv of its own, backend/tools/.venv (network); astropy is never a project dependency
make sky-vectors-lock    # re-pin backend/tools/sky-vectors.txt from sky-vectors.in (UPGRADE=1 moves every pin); then run make sky-vectors and read the fixture's diff: newer Earth-rotation predictions can move its last digits
make safari-probe [OUT=path]   # self-contained HTML that measures the contract's strings in any browser (#72); default frontend/dist/safari-probe.html
make tile-measure IMAGES="a.jpg b.jpg" OUT=dir   # compare tile formats and qualities for the gallery viewer on real images (#303); reads the images, writes a table and crops under OUT
make names-catalog       # rebuild backend/app/catalog/names.json from OpenNGC (network)
make objects-catalog     # rebuild backend/app/catalog/objects.json (Sharpless/Barnard/LDN/LBN/PGC) from VizieR (network)
make collections-catalog  # rebuild backend/app/catalog/collections.json (the Catalogues section's four entry lists, #302) from OpenNGC, two CDS tables and objects.json (network); run it after make names-catalog or make objects-catalog
make check-version TAG=v0.1.0   # the release workflow's tag guard: TAG must equal the version in pyproject, app/__init__.py, package.json and its lockfile
make fonts               # refresh fonts/*.ttf + LICENSES from Google Fonts (network); family list in backend/scripts/fetch_fonts.py
make favicons            # regenerate frontend/public/ icons from frontend/icon/icon-source.png
make record-fixtures IMAGE=path.jpg [OUT=dir]   # record nova fixtures from a real solve into backend/tests/fixtures/nova/ or OUT (network, needs the key)
make record-ai-fixtures DATA=dir IMAGE=<image id> [OUT=dir]   # record real Claude answers into backend/tests/fixtures/ai/ from a published image in a data dir, read-only (network; spends about $0.35 on the key in ANTHROPIC_API_KEY)
make ai-stream-fixtures   # rebuild backend/tests/fixtures/ai/stream-overview-*.sse (what the browser suite's fake Anthropic serves) from the recorded answers; run it after make record-ai-fixtures
make e2e          # Playwright: built frontend + uvicorn on a scratch data dir + a fake nova + a fake Anthropic, and the Vite dev proxy (app env: frontend/e2e/app.env)
make e2e-fixture  # regenerate frontend/e2e/fixtures/field.jpg
make screenshots  # regenerate docs/screenshots/*.png (README) from the e2e Orion fixture, the fake nova and the fake Anthropic
```

If a Makefile target doesn't exist yet, create it rather than documenting a raw command.

## Hard rules

- The user's uploaded JPG is never modified. Annotations render onto a copy at export time.
- Preview (browser canvas) and export (server Pillow) must produce the same layout. Both read
  the same annotation JSON and the same font files. Any change to one renderer requires the
  same change to the other and a regenerated contract: `make render-vectors`
  rewrites `tests/fixtures/render/vectors.json` and `frontend/src/editor/probe-strings.json` from `render.py`,
  `backend/tests/test_render_parity.py` fails while either is stale, `frontend/src/editor/metrics.ts` (pinned by `metrics.test.ts`) must be changed to match,
  the name ranking and alias policy are pinned the same way by `make names-vectors` (`tests/fixtures/names/vectors.json`,
  replayed by `backend/tests/test_names_vectors.py` and `frontend/src/editor/names.test.ts`),
  and the pixel diff in `frontend/e2e/parity.spec.ts` (Konva stage exported as PNG at a fixed zoom against
  the server's annotated preview, within the tolerance in SPEC § 9)
  must still pass. Konva needs a browser, so the pixel diff lives in the Playwright suite, not pytest.
- Never call nova.astrometry.net during tests. Use the recorded fixtures in `backend/tests/fixtures/nova/`
  (3.9° Orion field) and `backend/tests/fixtures/nova-narrow/` (1° Pelican field with `hd` stars);
  `frontend/e2e/fake-nova.mjs` replays the Orion set for the browser test, and can be switched to
  a failed or never-finishing job (`POST /_fake/mode`) for the failure spec.
- Never call Anthropic during tests. Use the recorded answers in `backend/tests/fixtures/ai/`
  (`make record-ai-fixtures`, which costs real money, re-records them); the writer is driven
  through a fake sender (`backend/tests/ai_helpers.py`), and the browser suite's app is pointed at
  `frontend/e2e/fake-anthropic.mjs` with `ANTHROPIC_BASE_URL`.
- Secrets (nova API key, password hash, session secret) live only in `data/config.json`
  and env vars. Never in the repo, never in logs, never returned by any API endpoint.
- Public (logged-out) routes are read-only and must never expose the editor, the config,
  or unpublished images.
- API responses and the page never carry server paths or raw exception text. Failures are
  plain language, with the nova status URL when one exists; tracebacks go to the server log.
- One container, one process supervisor. No sidecar services. SQLite, not Postgres.
- Keep the Docker image under 400 MB. Check with `docker image ls` after `make build`.

## Coding conventions

- Python 3.13+ (CI, the devcontainer and the Docker image run 3.15 via python:3.15-slim; the dev host venv is the system 3.14), type hints everywhere, ruff defaults, pytest. Pydantic models for every request/response.
- TypeScript strict. Function components + hooks. Zustand for editor state. No Redux.
- Component tests are `*.test.tsx` next to the component, with `// @vitest-environment jsdom` on line 1 (vitest stays in node otherwise); render with Testing Library and assert on the store or the DOM, never on internals.
- Coordinates: annotation geometry is stored in **original image pixels**, never in screen pixels.
  The canvas applies a single view transform (zoom, pan). Convert at the edges only.
- Fonts referenced by file name (e.g. `Inter-Regular.ttf`), never by family name, so browser and Pillow agree.
- Errors from the solver are surfaced to the user in plain language with the nova job URL when one exists.
- Small PRs. One feature or fix per branch. Conventional commit messages (`feat:`, `fix:`, `docs:`, `chore:`).
- Backlog lives in GitHub Issues, grouped by milestone (`gh issue list --milestone "Milestone 3: Editor v1"`).
  Reference issues from PRs (`Closes #12`); add new follow-ups as issues, not TODO comments.

## Working with Claude Code

- Dev environment is Ubuntu 26.04 under WSL2. Repo lives on the Linux filesystem (`~/astrocaption`), never under `/mnt/c`. Use Linux paths and tooling only; Docker is invoked from the WSL shell.
- Start each task by restating which SPEC.md section it implements and which milestone it belongs to.
- Ask before adding a dependency. Prefer the standard library and what's already installed.
  Backend dependencies are declared as floors in `backend/pyproject.toml` and pinned with hashes in
  `backend/requirements.txt` (what the image installs) and `requirements-dev.txt` (venv, CI); `make lock`
  rewrites both, Dependabot bumps the pins weekly, and a Dependabot PR that fails CI on a pin conflict
  is fixed by `make lock` on its branch.
- After finishing a feature: run `make lint test`, update SPEC.md if behaviour diverged from it,
  and note anything a self-hoster needs to know in `docs/INSTALL.md`.
- Don't scaffold ahead of the current milestone. Milestone order is in SPEC.md § 13.
- When unsure about UX intent, check SPEC.md § 6 (editor interactions) before guessing.
- Library docs: the Context7 MCP server covers FastAPI, Starlette, Pydantic, Pillow, httpx, React, Vite,
  Konva and similar; query it before answering API questions from memory. It has no entry for
  nova.astrometry.net: use https://astrometry.net/doc/net/api.html and the recorded fixtures instead.
- Flow: branch → `gh pr create` → `gh pr checks --watch` → `gh pr merge --squash` (the repo deletes
  the remote branch on merge; `--delete-branch` errors on the already-gone ref). Then `git checkout main && git pull`.
  `main` allows squash merges only (branch protection arrives with milestone 6). Never push to `main`.
  Cutting a release: in a `chore: release vX.Y.Z` PR bump `backend/pyproject.toml` and `backend/app/__init__.py`
  by hand and `frontend/package.json` (plus its lockfile) with `npm --prefix frontend version X.Y.Z --no-git-tag-version`;
  merge, then `git tag vX.Y.Z && git push origin vX.Y.Z`; `release.yml` does the rest. Dry-run with a `-rcN` tag first:
  the files must carry `X.Y.Z-rcN` for that tag, then a second chore PR bumps them to `X.Y.Z`. Don't re-run an old tag's
  workflow after a newer release has shipped: `latest` is guarded against it, `X.Y` is not (docs/RELEASING.md).
  `gh pr edit` and `gh pr update-branch` fail silently on this repo (GitHub's retired classic-projects API); change a
  PR body with `gh api -X PATCH repos/:owner/:repo/pulls/<n> -F body=@file`, and bring a PR that fell behind `main`
  (branch protection requires up-to-date branches) back with a local `git rebase origin/main` and
  `git push --force-with-lease`.
- Review ritual before a milestone PR: `/code-review high`, then a silent-failure pass
  (pr-review-toolkit agent) on the diff, then `/simplify`; fix, re-run `make lint test`, and let the
  owner smoke-test on `make dev` before committing.
- Under `make dev` the working tree is served by Vite on **:5173**. Port 8000 is the API alone plus whatever
  `backend/static` holds, which is the last `npm run build` (or docker build) output, not the branch you are on.
  Smoke-test frontend changes on :5173; a result on :8000 that matches the old behaviour is the stale bundle.
- `make install` runs `npm ci` only when the lockfile's content differs from what it last installed (a hash in
  `frontend/node_modules/.install-stamp`, #295; a hand-run `npm install <pkg>` counts as a difference, and
  `FORCE=1` always reinstalls), and refuses to run it while the `astrocaption-dev` unit is active (Vite would keep serving
  stale bundle hashes: 504 "Outdated Optimize Dep", blank page, no error). Stop the unit first, or
  `make install FORCE=1` to have it restarted afterwards. Same fix if you ever see those 504s:
  `sudo systemctl restart astrocaption-dev`. The unit's own start is exempt: after a pull that changed
  the lockfile, restarting the unit runs `npm ci` itself (#247).
- Don't switch git branches that add or remove `frontend/vite.config.ts` while `make dev` runs: Vite
  restarts without the `/api` proxy and the page goes blank (`make e2e`'s dev-proxy project catches a
  `vite.config.ts` that lost the proxy; it cannot see a live-restart). Stop the servers first (kill by
  port, not by process pattern). If `docker` needs `sudo`, the docker group hasn't taken effect in that shell yet.
