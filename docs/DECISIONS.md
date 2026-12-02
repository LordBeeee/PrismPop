# Implementation decisions

## P1 scope

P1 delivers a standalone renderer plus npm workspace and Docker scaffolding. API/web
workspaces intentionally contain only TypeScript entry points. Hono, React, Wrangler,
secrets, queues, OAuth and renderer job polling are implemented in their later phases.
Docker Compose runs a finite rendering task in P1; it does not start the future control plane.
The output directory is bind-mounted as `./out` so the operator can inspect video artifacts.
This section records the original P1 milestone; P3 now implements the API and web workspaces.

## Demo geometry and pacing

The baseline rules still default to ball radius 9, squeezeDot -0.6, squeezeTicks 12,
popCooldownS 0.4 and maxPopsPerStep 6. The P1 map explicitly overrides popCooldownS to
1.0 seconds and uses a long narrow wedge. These are supported map-level tuning controls.
Seed 42 is the acceptance fixture. There is no ball-count forcing, reduced ring limit or
simulation time scaling to manufacture a 30-second video. Rendering probes the real
simulation and rejects seeds outside the required 30–40 second output window in P1.
P2 adds the controller described below.

## Engine and assets

Physics uses pymunk 7.2.0 with a 1/120-second step, four steps per frame, ten solver
iterations and a spatial hash sized for the ball diameter. Contact normals from the
ball-to-edge callback are inverted to point from the surface toward the ball. Every
static edge has a stable identifier; contacts and candidate balls are processed in ID order.
Positions are tested for repeatability in the same pinned runtime. Engine floating-point
behavior can vary across operating systems and CPU architectures.

Rendering uses skia-python 144.1 and a CPU RGBA surface. Outfit is bundled from
https://github.com/google/fonts/tree/main/ofl/outfit under SIL OFL 1.1; its license is
stored alongside the font. No downloaded media or external sound samples are used.
P1 included pop ripples, ring shards and the explosion flash/shake/fade. P2 adds full
confetti, procedural audio and visual polish; current videos include AAC stereo audio.

Python packages, including transitive dependencies and test tools, use exact pins in
requirements.txt. The Python base image is fixed to 3.12.10 on Debian Bookworm; apt
security packages and FFmpeg follow the image's Debian repositories. npm uses a committed
package-lock.json. There are no TikTok or Cloudflare API calls in P1.

## P2 geometry and variation

Eleven curated JSON maps share a calibrated narrow squeeze spine to ensure growth while
surrounding channels, pegs and rotors change the paths of escaping balls. There are four
straight-only maps, five maps with arcs (one also has rotors), and two rotor maps. The
random composition generator selects a curated surrounding layout and changes the spine
width. Themes, reflection and quarter-turn rotation use an independent seeded stream.
Gravity rotates with the map so a visual rotation does not remove its working squeeze zone.
The mirror reverses rotor angular velocity. The account map-selection function is stateless;
P4 will supply the account's persisted previous map ID.

Map sources use Pydantic discriminated obstacle models, reject unknown/non-finite fields,
and validate compiled geometry and spawn clearance. Rotors validate their full swept disc.
Arcs are compiled into bounded segment chains; drawing uses separate shadow and main passes
to keep the joins continuous. The renderer uses the bundled variable font at weight 450.

## P2 pacing and reproducibility

Geometry variation is selected once from the requested seed. Effective seeds follow
`requested_seed + 7919 * k` for k=0..5. If none fits, the best candidate's cooldown is scaled
by 0.8 when slow or 1.25 when fast, followed by k=6..8. Probes stop at explosion and avoid
drawing, audio and the ending hold. A successful probe must explode between 26 and 36 seconds.
The encoded ending is at least 30 seconds, extending the hold for an early valid explosion.

The plan's fallback "use the count at 32 seconds as the limit" conflicts with its strict
1000–1500 ring-limit invariant when a map stalls. We preserve the invariant: fallback is
permitted only for a count in that range and is explicitly recorded as forced. Otherwise
the command fails. Unit tests exercise the seed search, cooldown adjustment and both
fallback outcomes. The acceptance study reports actual successes and failures.

Schema-2 sidecars store the complete compiled map, effective seed, final rules, ring limit,
variation and forced flag under both top-level fields and sim_params_json for later storage.
`--replay` loads those fields rather than regenerating a map. Probe and encoder must match
their position hash at the explosion frame. Cross-platform bitwise equality remains outside
the contract. P1 sidecars use schema 1 and are explicitly rejected by the P2 replay command.

## P2 sound and effects

Physics, visual effects and audio use separate random streams. Pop particles and confetti
derive from event IDs and expire after a bounded lifetime; redrawing a frame never duplicates
particles. NumPy synthesizes 44.1 kHz stereo PCM, limiting dense pop windows to 12 audible
events per 100 ms, with pan, envelope shaping and peak control. FFmpeg first streams video
to a temporary MP4, then muxes the procedural WAV as AAC without re-encoding video. Both
streams are verified before the final MP4 replaces the target. Temporary WAVs and MP4s
are removed on ordinary errors. The JSON includes the audio flag and event count.
Replay also verifies the saved final physics hash, first-100-frame pixel hash and WAV hash.

## P3 auth and data

P3 uses a Hono Worker, D1 and a React/Vite SPA with the shared Zod contracts. All state is
in D1. A single atomic insert protects first-run setup; TOTP counters, code consumption,
rate-limit reservations and owner-global email quotas are also protected by conditional
SQL updates/inserts. Accounts and initial slots, slot replacements, and account mutations
with their audit rows use transactional D1 batches. Sessions store a keyed hash of the
opaque cookie rather than the cookie itself. TOTP is single-use across login and step-up.
After login, the user may need to wait for the next TOTP period before step-up.

The initial plan omitted last_seen_at, TOTP replay counters and code/session binding. The
P3 migration adds those fields plus rate-lock state and supporting indexes. Idle session
writes are throttled to one per minute; the persisted cutoff can expire a session up to
one minute before twelve hours since the latest unpersisted request. Email quotas are
owner-wide rather than per-session to prevent creating sessions to bypass the limit.

Encryption uses field-specific authenticated data, so a ciphertext copied between account
IDs or fields cannot be decrypted. Password reveal remains a dedicated audited endpoint.
Account detail responses omit ciphertexts and OAuth fields entirely. Creation defaults
are separated from PATCH schemas because Zod defaults inside optional properties would
otherwise reset omitted fields during partial edits. Regression tests protect that behavior.

The only development Origin exception is the explicitly configured local Vite origin.
Production requires an HTTPS PUBLIC_BASE_URL and does not accept that development origin.
Native dev and Compose ports bind to loopback. Assets are cloned into mutable Responses
before security middleware adds headers; direct ASSETS binding Responses are immutable.

The pinned Wrangler release uses Miniflare 5 beta. Tests pin the same runtime version and
use its exported V4-options adapter, avoiding a second older vulnerable runtime. The final
npm audit has no known vulnerabilities. Package versions and lockfiles are explicit.

The CPU benchmark lives in test-only source and is never imported by the production entry.
It samples the app V8 isolate, because whole-process workerd CPU includes D1 and is not the
same as a Worker invocation's CPU budget. Results and limitations are recorded in P3.md.
## P7 database backups

The operator PC runs the nightly backup separately from the renderer. It
uses Wrangler's native D1 export so the backup comes from one database export
operation. A paginated Worker route would expose a broader read surface and
could observe different points in time between pages. Compression and
encryption run on the PC, and R2 lifecycle manages the 14-day retention.
[Cloudflare D1 export documentation](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
