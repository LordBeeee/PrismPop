# Renderer operation notes

## Start and inspect

Run `docker compose run --build --rm renderer` from the repository root with Docker Desktop
running in Linux container mode. This renders the default demo and exits. Artifacts appear in `out/`.
Open the MP4 and inspect the beginning, multiplication, explosion and fade. Check the JSON
for `final_ball_count > ring_limit`, 1080 × 1920, 30 fps and 30–40 second duration.
Use `ffprobe -v error -show_streams -show_format -of json out/p2.mp4` to inspect encoding.
The P2 output also needs an AAC stereo stream at 44.1 kHz.

`npm test` runs TypeScript checks followed by the renderer suite. `npm run lint` runs
TypeScript checks and Ruff. If `.venv` exists these commands use the native Python install;
otherwise they use Compose. Force container checks with `npm run test:docker` and
`npm run lint:docker`.

## Reproduce

Keep the video JSON sidecar. P2 replay uses the saved compiled map, effective seed and final
rules: `npm run render -- --replay out/p2.json --out out/replay.mp4`. Stay on the same
dependency versions and platform. The source map JSON may change without affecting replay.
Position and pixel determinism
tests cover the pinned runtime, not different Skia/Pymunk/FFmpeg versions. MP4 file-byte
identity is not an acceptance condition.

## Failures

- `Cannot connect to Docker`: start Docker Desktop and wait for its Linux engine; native
  Python rendering is available independently.
- `ffmpeg/ffprobe required`: install FFmpeg and ensure both executables are on PATH, or use Docker.
- `No valid pacing`: inspect `--headless-only --no-auto-pace --max-seconds 15` and the map's
  working squeeze zones. The automatic controller has a bounded search and never lowers
  the ring limit below 1000 to disguise a stalled map.
- Font load or Linux Skia import error: rebuild the image, which bundles the font and installs
  fontconfig, GL and EGL. Do not replace the bundled font with an unlicensed system font.
- Interrupted encode: the MP4 is published only after FFmpeg succeeds and its metadata is
  validated. A hard-killed process may leave a uniquely named `.partial` file; remove only
  that task's partial artifact before retrying.

P3 provides the local Studio described below. P4 adds queues, mock posting and
retention cleanup. [P4 operations](P4.md)

## P3 Studio

Run `npm ci`, `npm run setup:dev`, then `npm run dev`. The app opens at http://localhost:5173.
The first-run form needs SETUP_TOKEN from the ignored root .env. Save the one-time access
key and enroll the TOTP QR code before leaving setup. Never replace ENCRYPTION_KEY after
storing data without implementing a key-rotation migration. Keep SESSION_SECRET stable to
preserve sessions; changing it invalidates current sessions. Do not commit or share .env,
apps/api/.dev.vars, .state, test-results, or out/e2e credentials.

Native D1 persists under .state. `npm run db:migrate` only applies pending local migrations.
Docker Studio uses the named api-state volume and the same environment file. Never delete
the volume or native state as a routine way to fix login problems. First-run setup cannot
be repeated while an owner row exists; there is no unauthenticated reset endpoint.

Login requires the access key and a fresh TOTP code. The browser receives an opaque
HttpOnly, Secure, SameSite=Strict __Host-session cookie. Sessions expire after 12 hours
idle or 7 days absolute. Opening account details or changing sensitive data requires a
fresh TOTP or email step-up valid for 10 minutes. A TOTP counter is single-use across
login and step-up, including concurrent requests. If a code was used at login, use the
next code for step-up. Password reveal hides itself after 30 seconds or losing focus.

For email step-up, configure RESEND_API_KEY and a verified RESEND_FROM sender in .env,
then restart. Codes are delivered only to the stored owner's email, expire in 10 minutes,
are tied to the requesting session, and are limited to 3 sends per owner per hour.
Email delivery is disabled when not configured; TOTP remains available. Automated tests
use a mail stub and never deliver real email.

Rate limits reserve attempts atomically in D1 before checking credentials: at most five
failed logins per IP hash per 15 minutes, with a global 15-minute lock after ten failures.
Step-up has a separate five-failure limit per session. Wait for the window to expire
instead of deleting protection tables. Check that the PC clock is synchronized if valid
TOTP codes fail. Malformed/cross-origin requests and body sizes above 32 KiB are rejected.

The incremental P4 migrations add job leases, posting/outbox state, mock provider tables,
retention indexes and a maintenance cursor. They preserve existing owner/account data. Day
masks use bit 0 = Monday through bit 6 = Sunday; slots are HH:MM local to each account and
P4 converts them to UTC with DST checks. Start `npm run renderer:worker` alongside native
`npm run dev`; Docker's default Studio command starts the renderer-worker and cron services.

`npm run build` is a deployment dry run. Live D1 identifiers, production secrets, HTTPS
origin and actual deployment are configured in P7. The all-zero database ID is a local
placeholder. Never deploy APP_ENV=development or the placeholder ID as production.

## P2 acceptance study

Run `npm run contact-sheet` for the authored-layout gallery. Run `npm run validate:p2`
for the slow three-seed per-map health check and 50-seed pacing study. Results are saved
after each completed case, and the command exits with failure unless every health case
passes and at least 90% of pacing cases succeed. `--resume` is only for the same source
revision, runtime, study seed and case count; after changing maps or pacing code, start
a fresh report instead of reusing old results. The study is CPU-heavy and takes minutes.
Native npm tools write to docs/; the Docker fallback writes to the mounted out/ directory.
## P6 account statistics

The stats cron runs daily at 00:15 UTC (07:15 in Ho Chi Minh City). Wrangler and
the local cron helper both enqueue one maintenance message per connected account
in the configured TikTok mode. Start the Studio, connect a mock account, and use
the following command to trigger today's snapshot in local Wrangler:

```powershell
Invoke-RestMethod 'http://localhost:8787/cdn-cgi/local/scheduled?cron=15%200%20*%20*%20*&format=json'
```

Open the account detail to see the chart, recent video metrics, and CSV for 7,
14 or 30 UTC days. The mock provider counts local mock publications and reports
zero engagement for those videos. Follower and account-like totals are unavailable in mock.
Daily snapshots remain available after cleanup removes the rendered MP4 files.

After TikTok approves the Display API scopes, set
`TIKTOK_SCOPES=user.info.basic,video.publish,user.info.stats,video.list` alongside
the P0 credentials and reconnect the account. If additional scopes are already
approved and configured, retain them. Display API lists public videos. A private
`SELF_ONLY` post used for P5 validation is outside that list.
[Get User Info](https://developers.tiktok.com/docs/en/tiktok-api-v2-get-user-info) ·
[List Videos](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-list)

Each successful account job stores a total and up to four pages of 20 videos
published in the preceding 14 days. The Studio identifies a snapshot when more
pages may remain. Snapshots are keyed by UTC day, integration mode and TikTok
identity. At 100 accounts one successful sweep adds 300 queue operations
(send, delivery, acknowledgement) before retries, at most 500 Display API
requests before token refreshes, and at most 8,100 logical snapshot rows.
Physical D1 write counts include indexes and outbox work.
`npm run test:pipeline` checks 100 mock accounts on local D1, duplicate deliveries,
account isolation and CSV. Comparing statistics with TikTok and measuring the
production Worker still require P0.
## P7 production setup

Create a D1 database, an R2 Standard bucket and the three queues named in the
Wrangler config. Copy `apps/api/wrangler.jsonc` to the ignored
`apps/api/wrangler.production.json`. Set the real D1 name and ID, the R2 bucket
name, the production HTTPS origin and `APP_ENV=production`. Remove
`DEV_WEB_ORIGIN`. Keep `TIKTOK_MODE=mock` while P0 is pending. Set Wrangler
secrets for `ENCRYPTION_KEY`, `SESSION_SECRET`, `SETUP_TOKEN` and
`RENDERER_SECRET`. Add the TikTok client secret only when connecting TikTok.
Keep the encryption key in the secret store as it is also needed after D1 recovery.

```powershell
npm run deploy
npm run r2:lifecycle
npm run deploy -- --apply
npm run r2:lifecycle -- --apply
```

The first two commands build the deployment preview and show the lifecycle
commands. With `--apply`, they migrate remote D1, deploy the Worker, and add two
prefix-specific rules. Review existing rules before applying. The seven-day
video rule counts from upload time and serves as a backstop. The Worker removes
published videos after three days based on D1 state, subject to the seven-day
storage limit. The backup prefix expires after 14 days.
[R2 lifecycle commands](https://developers.cloudflare.com/r2/reference/wrangler-commands/)

Point the renderer at the production HTTPS origin by setting `API_URL` to that
origin and supplying the matching `RENDERER_SECRET`. Keep the renderer running
during the soak and monitor its job claims and uploads. In mock mode, verify
that posts reach published status, that statistics arrive, and that expired
objects are removed. Check the **Hàng đợi** dashboard for operational alerts.

### Nightly backup and restore drill

On the operator PC, supply a base64-encoded 32-byte `BACKUP_ENCRYPTION_KEY`
from the secret store and run `npm run backup:nightly` under a supervised
process with Wrangler access to D1 export and R2 upload. The process checks
every five minutes, starts the day's export from 01:00 UTC, and retries
failures. `npm run backup:d1` performs a one-off backup for the current UTC
day. The tool uses D1's native SQL export, compresses and encrypts it locally
with AES-256-GCM, then writes `backups/YYYY-MM-DD/d1.sql.gz.enc` to R2. D1
may block other requests during export. Keep the PC's backup scratch volume
protected because SQL is temporarily present during export and restore.
[D1 export behavior](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

`npm run backup:restore -- YYYY-MM-DD` downloads the backup, verifies the
authentication tag, imports into a disposable local D1 database, and reports
row counts. It leaves the production database untouched. For an isolated local
drill with Wrangler's default persistence next to the config, use
`npm run backup:d1 -- --local-config <path>` and
`npm run backup:restore -- --local-config <path> YYYY-MM-DD`.
The daily maintenance cron checks that the previous UTC day's backup exists
and reports missing backups on the queue dashboard.

For actual recovery, pause dispatch and the renderer before selecting a recovery
point. Test the backup in isolation first. To import it into a fresh remote
D1 database, copy the production config, change the D1 ID and name to the
recovery database, and run `npm run backup:restore -- YYYY-MM-DD --apply-to
<recovery-config>`. Invalidate old sessions and reconcile pending or publishing posts against
TikTok and R2 before reconnecting consumers. The D1 artifact contains metadata
and no MP4 files. Reconcile missing media using the saved render parameters.
If the incident falls within Cloudflare's Time Travel window, evaluate that
recovery option before importing an older archive.

### Free-tier report

`npm run usage:report -- --accounts 100 --backup-mb 3` projects one video per
account daily using the P4 benchmarks, an estimated P6 write allowance, and
five days of video storage. The backup size argument is the size of one
compressed backup in MB. The D1 read estimate covers the P4 posting workload.
For production measurements pass `--observed <json-file>` using keys from the
printed metric names. Values supplied that way are identified as observed.
The report exits with code 2 if usage reaches any listed limit.
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/) ·
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) ·
[Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) ·
[R2 pricing](https://developers.cloudflare.com/r2/pricing/)
