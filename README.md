# PrismPop

PrismPop creates vertical videos of balls multiplying when squeezed inside a circular arena.
The Studio includes the renderer, R2 video library, mock posting pipeline, and P6 account statistics.
Live OAuth and Display API validation depend on TikTok app registration and approved scopes in P0.
See [P7 operations](docs/RUNBOOK.md#p7-production-setup) for deployment, nightly backups,
restore drills and the Cloudflare usage report.
See [P8 audit and scale](docs/P8.md) for public pages, the mock walkthrough and the
1,000-account load test.

## Start the Studio

Requires Node.js 22.12+ and npm. From the repository root:

```powershell
npm ci
npm run setup:dev
npm run dev
```

Open **http://localhost:5173**. `setup:dev` creates a private ignored `.env` with randomly
generated keys if one does not already exist. For first-run setup, open `.env` locally and
use its `SETUP_TOKEN` in the setup form. Enter the owner's email, save the one-time access
key in a password manager, and scan the TOTP QR code with your authenticator app. Then log in
using the access key and a fresh six-digit TOTP code. Do not paste `.env` contents into chat.

Keep `.env` stable across restarts: its encryption key protects stored passwords and TOTP.
If `OWNER_EMAIL` is set, the setup email must match it. A TOTP code is single-use; wait for
the next code before performing step-up if the current code was just used for login.

`npm run dev` migrates local D1, starts Wrangler on port 8787, and starts Vite on port 5173.
The dashboard offers accounts, protected details, password reveal, time slots, security
settings and an audit history. First-run setup is atomic and available only while no owner
exists. Editing/deleting accounts and opening/revealing details require a ten-minute step-up.
Account details include a statistics chart, recent video metrics, and CSV export. The daily
snapshot also runs with mock connections. See [P6 statistics](docs/RUNBOOK.md#p6-account-statistics).

For automatic rendering, open a second terminal and run `npm run renderer:worker` with the
P2 Python/FFmpeg environment installed. Open an account, connect the mock provider, accept
consent and enable auto-post. Use Hàng đợi for approvals and Video for previews/re-rendering.
See [P4 setup and validation](docs/P4.md). The native dev command includes the local cron helper.

To run API, web, cron and renderer-worker in Docker instead:

```powershell
npm run setup:dev
npm run dev:docker
```

Do not run native and Docker Studio servers on the same ports. Docker uses its own D1 volume;
native D1 data lives in `.state`. The same `.env` is used by both, but their databases are
separate. Both Studio ports are bound to loopback for local use. Opening through a LAN IP
is outside this local setup; the secure session cookie is intended for localhost or HTTPS.

```powershell
npm test
npm run lint
npm run build
npm run e2e
```

`build` creates React static assets and a Worker **dry run**, without deploying anything.
E2E uses Chromium and an isolated D1 database with temporary credentials, not your real
owner database. If Chromium is missing, run `npx playwright install chromium` once.
`npm test` also runs the renderer and needs its Python environment or Docker; use
`npm run test:js` to check only the Node/Studio workspaces. `npm run bench:auth` runs the
local Worker CPU study with temporary credentials and D1 data.
See [P3 details](docs/P3.md) and [operation notes](docs/RUNBOOK.md).

## Render with Docker

Install and start Docker Desktop with Linux containers, then run from the repository root:

```powershell
docker compose run --build --rm renderer
```

The renderer produces `out/p2.mp4`, `out/p2.png` and `out/p2.json`, then exits successfully.
The MP4 uses 1080 × 1920, 30 fps, H.264, yuv420p, AAC stereo audio and fast-start encoding.
The JSON records
the seed, full map rules, ring limit, explosion time, duration, runtime versions and benchmark.
The renderer Compose service is limited to 2 CPUs and 2 GB RAM. Rendering is a separate
finite task; `npm run dev` starts the Studio.

```powershell
docker compose run --rm renderer list-maps
docker compose run --rm renderer render --map wedge --seed 42 --out /data/demo.mp4 --preview-png
docker compose run --rm renderer render --map wedge --seed 42 --headless-only
docker compose run --rm renderer-test
docker compose run --rm renderer-test ruff check .
```

## Run directly on Windows

Requires Python 3.12, Node.js 22 or later, and FFmpeg/ffprobe on PATH. All commands below
run from the repository root; there is no need to activate the virtual environment.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r apps/renderer/requirements.txt
npm ci
npm test
npm run lint
npm run render
```

The renderer npm commands use the project's `.venv` when present and otherwise invoke Docker.
On Linux/macOS create the same `.venv` with Python 3.12 and use `.venv/bin/python` and `npm`.

```powershell
npm run render -- --map wedge --seed 42 --out out/demo.mp4
npm run render -- --headless-only
npm run bench
```

For the Python CLI directly:

```powershell
$env:PYTHONPATH = 'apps/renderer'
.\.venv\Scripts\python.exe -m renderer.cli list-maps
.\.venv\Scripts\python.exe -m renderer.cli render --map wedge --seed 42 --out out/demo.mp4 --preview-png
```

## Simulation and P2 behavior

- One red ball starts in the selected map; gravity and ball-ball collisions are enabled.
- Two different arena/obstacle surfaces must press on the ball with opposing normals for
  12 consecutive 1/120-second steps. Ball-ball contacts do not trigger a split.
- Each split creates two balls of the next rainbow colour, wrapping violet back to red.
- A seeded integer limit between 1000 and 1500 is hidden from the video. The ring breaks into
  dynamic shards only after the ball count exceeds it; splitting then stops. The ending holds
  for 3 seconds and fades for 0.5 seconds.
- Simulation order and random streams are deterministic within the pinned runtime. Headless
  probing and rendering must match, and tests compare per-frame positions and the first
  100 rendered frames. Cross-platform bitwise equivalence is not promised.
- Automatic pacing tries up to six effective seeds, then three attempts with adjusted cooldown.
  Explosion must fall in 26–36 seconds; the video lasts 30–40 seconds, padding the hold if needed.
  An explicit `forced` fallback can use the count reached at 32 seconds only if the resulting
  limit remains 1000–1500. A stalled map fails instead of faking an explosion with a tiny limit.
- Eleven curated maps include at least four straight-edge maps, four curved maps and two
  rotor maps, plus a seeded `random_composition` generator. Maps validate through Pydantic.
  Segments, polylines, arcs, pegs and kinematic rotors participate in real collisions.
- Each render applies a seeded mirror, quarter-turn rotation and one of four themes. Gravity
  rotates with the geometry. Map selection helpers exclude an account's previous map.
- Each pop emits six short-lived particles and a coloured ripple. Explosion adds 300 rainbow
  confetti particles, a four-frame flash, outward ring shards and screen shake.
- Audio is synthesized from the event log at 44.1 kHz stereo: colour-dependent pentatonic
  blips, at most 12 per 100 ms, followed by a low sweep and noise burst at explosion.
- Saved sidecars capture the effective seed, compiled transformed geometry, final rules,
  ring limit, theme and forced flag, so replay does not depend on today's map JSON.

## P2 tools

```powershell
npm run render -- --map windmill --seed 42 --out out/p2.mp4
npm run render -- --replay out/p2.json --out out/p2-replay.mp4
npm run render -- --map random_composition --seed 73 --out out/random.mp4
npm run render -- --headless-only
npm run render -- --no-auto-pace --no-variation --map wedge --seed 42
npm run contact-sheet
npm run validate:p2
```

`--no-auto-pace` keeps the requested seed and map rules, but still rejects an out-of-window
video. Use `--headless-only --no-auto-pace` to diagnose its raw trajectory. Short probes can
use `--max-seconds 15`. The numeric ring limit is hidden unless map JSON sets `hud.showLimit`.

The contact sheet is written to `docs/contact-sheet.png` and shows actual unrotated
simulations so authored geometry can be compared. The slow acceptance study checks every
map on seeds 0, 1 and 42 for at least 20 pops in 15 seconds, then evaluates 50 random seeds
across the library against the 90% pacing threshold. It writes `docs/p2-validation.json`.
Use `npm run validate:p2 -- --resume` to continue the same unchanged study after interruption.
Fast unit tests run separately through `npm test`.

When npm falls back to Docker, gallery/study artifacts are saved under `out/` because that
directory is mounted into the container. Explicit container examples:

```powershell
docker compose run --rm renderer contact-sheet --out /data/contact-sheet.png
docker compose run --rm renderer validate --out /data/p2-validation.json --workers 2
docker compose run --rm renderer render --replay /data/p2.json --out /data/p2-replay.mp4
```

## Repository

```text
apps/renderer/    Python physics, drawing, encoding, CLI and tests
apps/api/         Hono Worker, D1 migrations, encryption, auth and account routes
apps/web/         React dashboard, Vite and web contract tests
packages/shared/  Shared Zod account/schedule schemas and TypeScript contracts
maps/             Curated map JSON
assets/fonts/     Bundled Outfit font and OFL license
docs/             Decisions, benchmark results and operation notes
scripts/          Cross-platform npm-to-renderer runner
```

TypeScript checks, API integration tests and web contracts run with the Python renderer suite
through npm test. P4 adds job polling, streamed uploads and the persistent renderer worker;
see [P4](docs/P4.md) for the complete local workflow and acceptance reports.
See [decisions](docs/DECISIONS.md), [benchmarks](docs/BENCH.md) and [runbook](docs/RUNBOOK.md).
