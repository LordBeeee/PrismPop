"""Rendered previews and a reproducible contact sheet from actual simulations."""

from pathlib import Path

import skia

from .draw import Painter, colour
from .maps import load_map, manifest, variant
from .sim import FPS, Simulation


def preview(name, seed, seconds, out: Path, *, vary=True):
    m = load_map(name, seed)
    m = variant(m, seed) if vary else m
    sim = Simulation(m, seed)
    for _ in range(round(seconds * FPS)):
        sim.frame()
    painter = Painter(m)
    painter.draw(sim)
    painter.save_png(out)
    return painter


def contact_sheet(out: Path, seed=42):
    names = [d["id"] for d in manifest()] + ["random_composition"]
    cols, width, tile_height = 4, 400, 770
    rows = (len(names) + cols - 1) // cols
    surface = skia.Surface(cols * width, rows * tile_height + 90)
    canvas = surface.getCanvas()
    canvas.clear(colour("#080D1B"))
    heading_font = Painter().fonts[38]
    canvas.drawString("PRISMPOP / P2 MAP COLLECTION", 30, 55, heading_font,
                      skia.Paint(Color=colour("#EAF1FA"), AntiAlias=True))
    for index, name in enumerate(names):
        # Unrotated previews expose authored geometry; seed still drives real physics.
        m = load_map(name, seed)
        sim = Simulation(m, seed)
        for _ in range(8 * FPS):
            sim.frame()
        painter = Painter(m)
        painter.draw(sim)
        x, y = index % cols * width, index // cols * tile_height + 90
        image = painter.surface.makeImageSnapshot()
        canvas.drawImageRect(image, skia.Rect.MakeXYWH(x + 6, y, width - 12, 690))
        font = painter.fonts[26]
        canvas.drawString(name, x + 18, y + 723, font,
                          skia.Paint(Color=colour("#EAF1FA"), AntiAlias=True))
        kinds = ", ".join(sorted(set(m.obstacle_types)))
        canvas.drawString(kinds, x + 18, y + 754, painter.fonts[22],
                          skia.Paint(Color=colour("#83A5BE"), AntiAlias=True))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(bytes(surface.makeImageSnapshot().encodeToData()))
    return {"path": str(out), "maps": len(names), "seed": seed,
            "width": cols * width, "height": rows * tile_height + 90}
