"""Settings for the Pahunch pipeline (Nepal)."""

THRESHOLDS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300]

# fine   = H3 resolution 7 (about 5 km2 per hexagon), every hospital up to 120 min
# coarse = H3 resolution 6 (about 36 km2 per hexagon), every hospital up to 300 min
LAYERS = {
    "fine":   {"res": 7, "max_min": 120, "search_km": 160},
    "coarse": {"res": 6, "max_min": 300, "search_km": 330},
}

# Walking leg: from a hexagon centre to the nearest drivable road (and from the road
# to the hospital), straight-line distance x WALK_DETOUR at WALK_KMH.
WALK_KMH = 3.0
WALK_DETOUR = 1.3
# Beyond this the walk alone is longer than 5 hours, so the hexagon is left blank.
MAX_SNAP_M = 15000

OSRM_IMAGE = "ghcr.io/project-osrm/osrm-backend:v5.27.1"
NEPAL_PBF = "https://download.geofabrik.de/asia/nepal-latest.osm.pbf"
