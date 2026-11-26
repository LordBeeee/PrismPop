"""Run from apps/renderer: python -m renderer.cli ..."""

import argparse
import json
import sys
import time
from pathlib import Path

from .maps import load_map, manifest, variant
from .pacing import prepare
from .sim import FPS, Simulation


def main(argv=None):
    parser = argparse.ArgumentParser(description="PrismPop offline ball video renderer")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list-maps", help="List curated maps")
    gallery = commands.add_parser("contact-sheet", help="Draw every map from a real simulation")
    gallery.add_argument("--out", type=Path, default=Path("docs/contact-sheet.png"))
    gallery.add_argument("--seed", type=int, default=42)
    study = commands.add_parser("validate", help="Run the slow P2 acceptance study")
    study.add_argument("--out", type=Path, default=Path("docs/p2-validation.json"))
    study.add_argument("--count", type=int, default=50)
    study.add_argument("--workers", type=int, default=2)
    study.add_argument("--seed", type=int, default=20261126)
    study.add_argument("--resume", action="store_true")
    for name in ("render", "bench"):
        p = commands.add_parser(name)
        p.add_argument("--map", default="windmill")
        p.add_argument("--seed", type=int, default=42)
        p.add_argument("--out", type=Path, default=Path("/data/p1.mp4"))
        p.add_argument("--headless-only", action="store_true")
        p.add_argument("--max-seconds", type=float, default=40)
        p.add_argument("--preview-png", action="store_true")
        p.add_argument("--threads", type=int, default=2)
        p.add_argument("--no-auto-pace", action="store_true")
        p.add_argument("--no-variation", action="store_true")
        p.add_argument("--replay", type=Path,
                       help="Use the exact map, seed and rules in a P2 sidecar")
    args = parser.parse_args(argv)
    try:
        if args.command == "list-maps":
            for d in manifest():
                print(f"{d['id']}\t{d['kind']}\t{d['name']}")
            print("random_composition\trandom_composition\tSeeded generator")
            return 0
        if args.command == "contact-sheet":
            from .gallery import contact_sheet
            print(json.dumps(contact_sheet(args.out, args.seed), indent=2))
            return 0
        if args.command == "validate":
            from .validation import validate
            if not 1 <= args.count <= 1000 or not 1 <= args.workers <= 8:
                raise ValueError("count must be 1–1000 and workers 1–8")
            result = validate(args.out, count=args.count, workers=args.workers,
                              seed=args.seed, resume=args.resume)
            print(json.dumps(result, indent=2))
            return 0 if result["passed"] else 1
        if not 0 < args.max_seconds <= 120:
            raise ValueError("max-seconds must be in (0, 120]")
        m = load_map(args.map, args.seed)
        if args.replay and args.headless_only:
            raise ValueError("--replay is for video rendering; omit --headless-only")
        if args.headless_only:
            started = time.perf_counter()
            if not args.no_auto_pace and args.max_seconds >= 36:
                p = prepare(m, args.seed, vary=not args.no_variation)
                result = {"seed": args.seed, "map_id": m.id, "finished": True,
                          "effective_seed": p.effective_seed, "forced": p.forced,
                          "explode_s": p.probe.explode_tick / 120, "duration_s": p.frames / FPS,
                          "ring_limit": p.probe.ring_limit, "attempts": len(p.attempts),
                          "elapsed_seconds": p.elapsed_seconds}
                print(json.dumps(result, indent=2))
                return 0
            m = variant(m, args.seed) if not args.no_variation else m
            sim = Simulation(m, args.seed)
            for _ in range(round(args.max_seconds * FPS)):
                sim.frame()
                if sim.finished:
                    break
            result = {"seed": args.seed, "map_id": m.id, "balls": len(sim.balls),
                      "ring_limit": sim.ring_limit, "finished": sim.finished,
                      "explode_s": sim.explode_tick / 120 if sim.explode_tick else None,
                      "duration_s": sim.time, "position_hash": sim.position_hash(),
                      "elapsed_seconds": round(time.perf_counter() - started, 3)}
        else:
            from .encode import render_video
            result = render_video(m, args.seed, args.out, max_seconds=args.max_seconds,
                                  preview_png=args.preview_png, threads=args.threads,
                                  auto_pace=not args.no_auto_pace, vary=not args.no_variation,
                                  replay=json.loads(args.replay.read_text())
                                  if args.replay else None)
        print(json.dumps(result, indent=2))
        return 0
    except (ValueError, RuntimeError, OSError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
