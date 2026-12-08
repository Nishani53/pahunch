"""Build Pahunch: drive-plus-walk times from every part of Nepal to every hospital.

Steps
1. Download Nepal's OpenStreetMap extract (Geofabrik).
2. Pull out hospitals (amenity=hospital or healthcare=hospital), plus any in
   setup/extra_hospitals.csv, minus any in setup/drop_hospitals.txt.
3. Keep drivable roads and ferries, prepare them with OSRM using a Nepal speed
   profile (pipeline/car_nepal.lua) and start a local routing server (Docker).
4. Cover Nepal with H3 hexagons and ask OSRM for the time from every hexagon
   centre to every hospital that could be in range. The walk from the hexagon
   centre to the nearest road is added at walking speed.
5. Write OUT/hospitals.json, OUT/NP-fine.json, OUT/NP-coarse.json, OUT/meta.json.

Usage: python pipeline/build.py OUT_DIR [--work DIR]
"""
import argparse
import concurrent.futures as cf
import csv
import datetime as dt
import json
import math
import os
import re
import subprocess
import time

import h3
import requests
from shapely.geometry import Point, shape
from shapely.ops import unary_union
from shapely.prepared import prep

from config import (LAYERS, MAX_SNAP_M, NEPAL_PBF, OSRM_IMAGE, THRESHOLDS, WALK_DETOUR,
                    WALK_KMH)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OSRM = "http://127.0.0.1:5000"
CHUNK_CELLS = 150
CHUNK_DESTS = 350
NOT_HUMAN = re.compile(r"veterin|animal|pashu|livestock|\bvet\b", re.I)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def run(cmd):
    log("$", " ".join(cmd))
    subprocess.run(cmd, check=True)


# ---------------------------------------------------------------- districts
def load_districts():
    gj = json.load(open(os.path.join(ROOT, "data", "districts.geojson")))
    names = [f["properties"]["district"] for f in gj["features"]]
    geoms = [shape(f["geometry"]).buffer(0) for f in gj["features"]]
    return names, geoms


def district_of(lat, lon, geoms, prepped):
    p = Point(lon, lat)
    for i, g in enumerate(prepped):
        if g.contains(p):
            return i
    # just outside every polygon (border, river): nearest district
    return min(range(len(geoms)), key=lambda i: geoms[i].distance(p))


# ---------------------------------------------------------------- hospitals
def hospital_type(tags):
    op = (tags.get("operator:type") or "").lower()
    name = (tags.get("name:en") or tags.get("name") or "").lower()
    if op in ("government", "public", "state", "military"):
        return "gov"
    if op == "private":
        return "private"
    if op in ("community", "cooperative"):
        return "community"
    if op in ("ngo", "religious", "charitable", "non_profit"):
        return "ngo"
    if re.search(r"provincial|district hospital|zonal|primary health|regional hospital|"
                 r"teaching hospital|academy of health|army|police hospital", name):
        return "gov"
    return "unknown"


def extract_hospitals(pbf, work, dnames, dgeoms):
    hp = f"{work}/hosp.osm.pbf"
    run(["osmium", "tags-filter", "--overwrite", "-o", hp, pbf,
         "nwr/amenity=hospital", "nwr/healthcare=hospital"])
    gj_path = f"{work}/hosp.geojson"
    run(["osmium", "export", "--overwrite", "-a", "type,id", "-f", "geojson", "-o", gj_path, hp])
    drop = {l.strip() for l in open(os.path.join(ROOT, "setup", "drop_hospitals.txt"))
            if l.strip() and not l.startswith("#")}
    prepped = [prep(g) for g in dgeoms]
    out = []
    for f in json.load(open(gj_path))["features"]:
        t = f["properties"]
        hid = t.get("@type", "x")[0] + str(t.get("@id"))
        name = t.get("name:en") or t.get("name") or ""
        if hid in drop or not name or NOT_HUMAN.search(name):
            continue
        if f["geometry"]["type"] not in ("Point", "Polygon", "MultiPolygon"):
            continue
        c = shape(f["geometry"]).representative_point()
        out.append({"id": hid, "name": name, "name_ne": t.get("name:ne", ""),
                    "type": hospital_type(t), "beds": t.get("beds", ""),
                    "er": t.get("emergency") == "yes",
                    "lat": round(c.y, 5), "lon": round(c.x, 5)})
    for r in csv.DictReader(open(os.path.join(ROOT, "setup", "extra_hospitals.csv"))):
        out.append({"id": r["id"], "name": r["name"], "name_ne": r.get("name_ne", ""),
                    "type": r.get("type") or "unknown", "beds": "", "er": False,
                    "lat": float(r["lat"]), "lon": float(r["lon"])})
    # the same hospital is often mapped twice (a point and a building): keep one
    out.sort(key=lambda h: (h["id"][0] != "w", h["id"]))  # prefer buildings
    kept = []
    for h in out:
        if any(km_between((h["lat"], h["lon"]), (k["lat"], k["lon"])) < 0.15
               and h["name"][:6].lower() == k["name"][:6].lower() for k in kept):
            continue
        kept.append(h)
    nepal = unary_union(dgeoms).buffer(0.02)
    kept = [h for h in kept if nepal.contains(Point(h["lon"], h["lat"]))]
    for h in kept:
        h["district"] = dnames[district_of(h["lat"], h["lon"], dgeoms, prepped)]
    log(len(kept), "hospitals")
    return kept


# ---------------------------------------------------------------- routing
def build_graph(pbf, work):
    os.makedirs(f"{work}/osrm", exist_ok=True)
    run(["osmium", "tags-filter", "--overwrite", "-o", f"{work}/osrm/graph.osm.pbf", pbf,
         "w/highway", "w/route=ferry", "r/type=restriction"])
    vol = f"{os.path.abspath(work)}/osrm:/data"
    prof = f"{HERE}/car_nepal.lua:/opt/car_nepal.lua"
    base = ["docker", "run", "--rm", "-v", vol, "-v", prof, OSRM_IMAGE]
    run(base + ["osrm-extract", "-p", "/opt/car_nepal.lua", "/data/graph.osm.pbf"])
    run(base + ["osrm-partition", "/data/graph.osrm"])
    run(base + ["osrm-customize", "/data/graph.osrm"])
    run(["docker", "run", "-d", "--name", "osrm", "-p", "5000:5000", "-v", vol, OSRM_IMAGE,
         "osrm-routed", "--algorithm", "mld", "--max-table-size", "100000", "/data/graph.osrm"])
    for _ in range(120):
        try:
            requests.get(f"{OSRM}/nearest/v1/driving/85.3,27.7", timeout=5)
            log("OSRM is up")
            return
        except requests.RequestException:
            time.sleep(5)
    raise RuntimeError("OSRM did not start")


def osrm_table(sess, srcs, dsts):
    """Seconds from each src to each dst, plus each point's distance to the road (m)."""
    pts = srcs + dsts
    coords = ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in pts)
    n = len(srcs)
    url = (f"{OSRM}/table/v1/driving/{coords}?annotations=duration"
           f"&sources={';'.join(map(str, range(n)))}"
           f"&destinations={';'.join(map(str, range(n, len(pts))))}")
    for attempt in range(4):
        try:
            j = sess.get(url, timeout=900).json()
            if j.get("code") == "Ok":
                return (j["durations"], [w["distance"] for w in j["sources"]],
                        [w["distance"] for w in j["destinations"]])
            raise RuntimeError(j.get("message"))
        except Exception as e:  # noqa: BLE001
            log("table retry", attempt, e)
            time.sleep(3 * (attempt + 1))
    raise RuntimeError("OSRM table failed")


def km_between(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 12742 * math.asin(math.sqrt(h))


def walk_s(m):
    return m * WALK_DETOUR / (WALK_KMH / 3.6)


def compute_layer(cells, hospitals, max_min, search_km, table=osrm_table, workers=4):
    """{cell: [(hospital_index, minutes), ...]} for every cell within MAX_SNAP_M of a road."""
    cells = sorted(cells)
    chunks = [cells[i:i + CHUNK_CELLS] for i in range(0, len(cells), CHUNK_CELLS)]
    hpts = [(h["lat"], h["lon"]) for h in hospitals]

    def work(chunk):
        sess = requests.Session()
        pts = [h3.cell_to_latlng(c) for c in chunk]
        mid = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        reach = search_km + max(km_between(mid, p) for p in pts)
        cand = [i for i, hp in enumerate(hpts) if km_between(mid, hp) <= reach] or [0]
        res = {c: [] for c in chunk}
        snapped = None
        for j in range(0, len(cand), CHUNK_DESTS):
            dsel = cand[j:j + CHUNK_DESTS]
            dur, ssrc, sdst = table(sess, pts, [hpts[i] for i in dsel])
            snapped = ssrc
            for a, c in enumerate(chunk):
                if ssrc[a] > MAX_SNAP_M:
                    continue
                for b, hi in enumerate(dsel):
                    if dur[a][b] is None:
                        continue
                    m = (dur[a][b] + walk_s(ssrc[a]) + walk_s(sdst[b])) / 60
                    if m <= max_min:
                        res[c].append((hi, int(round(m))))
        return {c: sorted(res[c], key=lambda t: t[1])
                for a, c in enumerate(chunk) if snapped[a] <= MAX_SNAP_M}

    result = {}
    with cf.ThreadPoolExecutor(workers) as ex:
        for k, part in enumerate(ex.map(work, chunks)):
            result.update(part)
            if k % 25 == 0:
                log(f"  chunk {k + 1}/{len(chunks)}")
    return result


def pack(layer, res, max_min, hospitals, dgeoms):
    used = sorted({hi for pairs in layer.values() for hi, _ in pairs})
    local = {hi: k for k, hi in enumerate(used)}
    cells = sorted(layer)
    prepped = [prep(g) for g in dgeoms]
    return {
        "res": res, "max": max_min,
        "hosp": [hospitals[hi]["id"] for hi in used],
        "cells": cells,
        "dist": [district_of(*h3.cell_to_latlng(c), dgeoms, prepped) for c in cells],
        "pairs": [[v for hi, m in layer[c] for v in (local[hi], m)] for c in cells],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--work", default="work")
    a = ap.parse_args()
    os.makedirs(a.work, exist_ok=True)
    os.makedirs(a.out, exist_ok=True)

    dnames, dgeoms = load_districts()
    pbf = f"{a.work}/nepal.osm.pbf"
    run(["curl", "-sSL", "--fail", "--retry", "4", "-o", pbf, NEPAL_PBF])
    hospitals = extract_hospitals(pbf, a.work, dnames, dgeoms)
    build_graph(pbf, a.work)
    write_all(hospitals, dnames, dgeoms, a.out, osrm_table)
    subprocess.run(["docker", "rm", "-f", "osrm"], check=False)


def write_all(hospitals, dnames, dgeoms, out, table):
    nepal = unary_union(dgeoms)
    sizes = {}
    for name, cfg in LAYERS.items():
        cells = list(h3.h3shape_to_cells(h3.geo_to_h3shape(nepal), cfg["res"]))
        log(f"{name}: {len(cells)} hexagons")
        layer = compute_layer(cells, hospitals, cfg["max_min"], cfg["search_km"], table=table)
        json.dump(pack(layer, cfg["res"], cfg["max_min"], hospitals, dgeoms),
                  open(f"{out}/NP-{name}.json", "w"), separators=(",", ":"))
        sizes[name] = len(layer)
    json.dump({"built": dt.date.today().isoformat(), "source": "OpenStreetMap", "hospitals": hospitals},
              open(f"{out}/hospitals.json", "w"), separators=(",", ":"))
    w, s, e, n = nepal.bounds
    json.dump({"built": dt.date.today().isoformat(), "cells": sizes, "districts": dnames,
               "thresholds": THRESHOLDS, "walk_kmh": WALK_KMH,
               "bbox": [round(w, 3), round(s, 3), round(e, 3), round(n, 3)]},
              open(f"{out}/meta.json", "w"), indent=1)
    log("done", sizes)


if __name__ == "__main__":
    main()
