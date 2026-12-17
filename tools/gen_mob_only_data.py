#!/usr/bin/env python3
"""Builds the datapack overrides that keep only the monsters of the dungeon mods.

Usage: python3 tools/gen_mob_only_data.py <mods folder or jars...>

For every jar of the mods listed in MODS it writes into kubejs/data:
  * every NeoForge biome modifier -> {"type": "neoforge:none"}  (no natural spawns, ores, trees or plants)
  * every structure -> the same structure with "biomes": []      (never generates in new chunks)
The Aether is left alone: its things only exist in its own dimension, and its portal is turned off in its config.
Run it again after updating one of the mods.
"""
import json, sys, zipfile, pathlib, re

MODS = ["born_in_chaos_v1", "mobs_of_mythology", "species", "legendary_monsters", "cataclysm", "mowziesmobs"]
OUT = pathlib.Path(__file__).resolve().parent.parent / "kubejs" / "data"
MODIFIER = re.compile(r"^data/([^/]+)/neoforge/biome_modifier/(.+\.json)$")
STRUCTURE = re.compile(r"^data/([^/]+)/worldgen/structure/(.+\.json)$")


def jars(args):
    for a in args:
        p = pathlib.Path(a)
        yield from (sorted(p.glob("*.jar")) if p.is_dir() else [p])


def only_if_loaded(data, mod):
    """Ignored when the mod is missing (else the world would not load: the override names the mod's own types)."""
    return {"neoforge:conditions": [{"type": "neoforge:mod_loaded", "modid": mod}], **data}


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main(args):
    counts = {}
    for jar in jars(args):
        with zipfile.ZipFile(jar) as z:
            for name in z.namelist():
                m = MODIFIER.match(name)
                if m and m.group(1) in MODS:
                    write(OUT / m.group(1) / "neoforge" / "biome_modifier" / m.group(2), only_if_loaded({"type": "neoforge:none"}, m.group(1)))
                    counts[m.group(1)] = counts.get(m.group(1), 0) + 1
                    continue
                m = STRUCTURE.match(name)
                if m and m.group(1) in MODS:
                    data = json.loads(z.read(name).decode("utf-8"))
                    if "biomes" not in data:
                        print(f"skipped (no biomes field): {name}")
                        continue
                    data["biomes"] = []
                    write(OUT / m.group(1) / "worldgen" / "structure" / m.group(2), only_if_loaded(data, m.group(1)))
                    counts[m.group(1)] = counts.get(m.group(1), 0) + 1
    for ns in MODS:
        print(f"{ns}: {counts.get(ns, 0)} files")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1:])
