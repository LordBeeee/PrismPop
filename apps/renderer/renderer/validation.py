"""Slow P2 acceptance study, separate from fast unit tests, with resumable evidence."""

import json
import random
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

from .maps import load_map, manifest, variant
from .pacing import prepare
from .sim import FPS, Simulation


def health_case(case):
    name, seed = case
    m = variant(load_map(name, seed), seed)
    sim = Simulation(m, seed)
    for _ in range(15 * FPS):
        sim.frame()
    pops = sum(e[1] == "pop" for e in sim.events)
    return {"map_id": name, "seed": seed, "pops_in_15s": pops, "passed": pops >= 20}


def pacing_case(case):
    name, seed = case
    started = time.perf_counter()
    try:
        p = prepare(load_map(name, seed), seed)
        return {"map_id": name, "seed": seed, "passed": p.probe.in_window,
                "explode_s": p.probe.explode_tick / 120, "duration_s": p.frames / FPS,
                "effective_seed": p.effective_seed, "ring_limit": p.probe.ring_limit,
                "cooldown_s": p.map.rules.pop_cooldown_s, "forced": p.forced,
                "attempts": len(p.attempts), "elapsed_s": round(time.perf_counter() - started, 3)}
    except RuntimeError as error:
        return {"map_id": name, "seed": seed, "passed": False, "error": str(error),
                "elapsed_s": round(time.perf_counter() - started, 3)}


def validate(out: Path, *, count=50, workers=2, seed=20261126, resume=False):
    names = [d["id"] for d in manifest()] + ["random_composition"]
    rng = random.Random(seed)
    health = [(name, s) for name in names for s in (0, 1, 42)]
    cases = [(names[i % len(names)], rng.randrange(1, 2**31)) for i in range(count)]
    report = {"schema_version": 1, "study_seed": seed, "case_count": count,
              "health": [], "pacing": []}
    if resume and out.exists():
        report = json.loads(out.read_text(encoding="utf-8"))
        if (report["study_seed"], report["case_count"]) != (seed, count):
            raise ValueError("Resume settings do not match saved study")
    out.parent.mkdir(parents=True, exist_ok=True)

    def save():
        report["health"].sort(key=lambda r: (r["map_id"], r["seed"]))
        report["pacing"].sort(key=lambda r: (r["map_id"], r["seed"]))
        report["health_passed"] = len(report["health"]) == len(health) and all(
            r["passed"] for r in report["health"])
        report["success_rate"] = sum(r["passed"] for r in report["pacing"]) / count
        report["complete"] = len(report["pacing"]) == count and len(report["health"]) == len(health)
        report["passed"] = (report["complete"] and report["health_passed"]
                            and report["success_rate"] >= 0.9)
        temp = out.with_suffix(".tmp")
        temp.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        temp.replace(out)

    with ProcessPoolExecutor(max_workers=workers) as pool:
        for key, tasks, function in (("health", health, health_case),
                                     ("pacing", cases, pacing_case)):
            done = {(r["map_id"], r["seed"]) for r in report[key]}
            futures = [pool.submit(function, task) for task in tasks if task not in done]
            for future in as_completed(futures):
                result = future.result()
                report[key].append(result)
                save()
                print(f"{key} {len(report[key])}/{len(tasks)}: "
                      f"{result['map_id']} seed={result['seed']} passed={result['passed']}",
                      flush=True)
    save()
    return {k: v for k, v in report.items() if k not in ("health", "pacing")}
