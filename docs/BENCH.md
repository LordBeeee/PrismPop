# P1 benchmark

The P2 benchmark and multi-seed performance limits are recorded in [P2 results](P2.md).
The measurements below preserve the original P1 baseline.

The acceptance demo is `wedge`, seed `42`. The committed map uses the original
1000–1500 seeded limit, fixed 120 Hz simulation and 30 fps output. No reduced count
or forced explosion is used.

## Reproduce

```powershell
npm run bench
docker compose run --rm renderer bench --map wedge --seed 42 --out /data/container-bench.mp4 --preview-png
```

Each run writes a JSON sidecar with render elapsed time, headless probe time,
encoding settings, output size and runtime versions. Linux cgroup v2 memory peak,
memory limit and CPU quota are also recorded when available. This peak includes
Python and its FFmpeg child. The Compose service applies 2 CPU and 2 GB RAM limits.
Native runs only constrain FFmpeg to two encoding threads; they do not establish
the container resource target.

## Recorded results

Measured on 26 November 2026 on the operator PC. Both runs use Python 3.12.10,
pymunk 7.2.0, skia-python 144.1 and numpy 2.4.4. Wall times exclude image building
and dependency installation, and include the headless probe, physics replay, drawing,
encoding and ffprobe validation. Other development checks were running during parts
of the native run; this is an observation, not a dedicated hardware benchmark.

| Metric | Windows native | Docker Linux x86_64 |
| --- | ---: | ---: |
| Total render time | 139.169 s | 55.929 s |
| Headless probe | 26.847 s | 14.684 s |
| Video duration | 31.633 s | 31.600 s |
| Explosion time | 28.108 s | 28.100 s |
| Frames at 30 fps | 949 | 948 |
| Random ring limit | 1327 | 1327 |
| Ball count at explosion | 1328 | 1328 |
| MP4 size | 7,786,417 bytes | 7,842,976 bytes |
| CPU quota | Not enforced | 2 CPUs |
| Memory limit | Not enforced | 2,147,483,648 bytes |
| Peak cgroup memory | Not measured | 313,569,280 bytes (299.04 MiB) |

Docker quota was read from `cpu.max = 200000 100000`; memory comes from `memory.max`
and `memory.peak`. The sample meets the 3-minute, 2-GB envelope and the 25-second
probe target in the container. It is a 31.6-second demo, not a measured worst case
for all 40-second maps/seeds. P2 expands pacing and performance coverage.

The small timing/position difference between Windows and Linux is why determinism
is scoped to the same pinned platform. Each render independently verified that its
headless simulation and encoded replay had identical final position hashes.

FFprobe confirms H.264 High, 1080 × 1920, 30/1 fps and yuv420p. Visual inspection
covered the initial ball, dense pre-explosion arena, released ring shards and ending
fade. P1 intentionally has no audio stream.

Generated artifacts (ignored by git) are `out/p1.mp4`, `out/p1.png`, `out/p1.json`
and `out/container-bench.mp4`, `out/container-bench.png`, `out/container-bench.json`.
