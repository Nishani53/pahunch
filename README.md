https://nareshkhanal.com.np/pahunch/
# Pahunch · पहुँच

**How many hospitals can you reach in time, by road and on foot?** An open map of travel times to every hospital in Nepal.

Pick a travel time from 10 minutes to 5 hours. The map colors every part of Nepal by how many hospitals can be reached in that time. Red means none. Click a spot to list the hospitals that reach it, nearest first. Click a hospital to see its own service area, and try "What if it closed?" to see which places would lose all coverage. "Districts with the least reach" ranks all 77 districts.

> **In an emergency, call 102 for an ambulance.** Times are rough estimates. They do not include landslides, monsoon closures, river crossings or waiting for a vehicle.

## How it builds itself

`.github/workflows/build.yml` builds the whole country in one run (about an hour) and runs again by itself every 3 months. Each run:

1. Downloads Nepal's OpenStreetMap extract from Geofabrik.
2. Takes every hospital (`amenity=hospital` or `healthcare=hospital`). Veterinary hospitals and duplicates are removed. Hospitals can be added in `setup/extra_hospitals.csv` or removed in `setup/drop_hospitals.txt`.
3. Prepares the road network with [OSRM](https://project-osrm.org/) using `pipeline/car_nepal.lua`, a car profile with speeds lowered for Nepal (for example trunk 50, primary 40, secondary 30, tertiary 25, rural roads and tracks 10 to 18 km/h). Posted speed limits are ignored.
4. Covers Nepal with [H3](https://h3geo.org/) hexagons and asks OSRM for the time from each hexagon centre to every hospital that could be in range. The walk from the hexagon centre to the nearest drivable road is added at 3 km/h, with straight-line distance × 1.3 for winding trails. Hexagons more than a 5 hour walk from any road are left blank.
5. Saves results on the `data` branch (one commit, so the repo stays small) and publishes the site.

## Data files

| File | Hexagons | Hospitals kept |
|---|---|---|
| `NP-fine.json` | H3 res 7, about 5 km² | all within 2 hours |
| `NP-coarse.json` | H3 res 6, about 36 km² | all within 5 hours |
| `hospitals.json` | | name, Nepali name, owner type, beds, district |
| `meta.json` | | build date, district list |

## Limits

- Hospital coverage depends on OpenStreetMap. Some hospitals are missing or have no owner type. Adding them to OpenStreetMap fixes the map at the next refresh.
- Road speeds are rough averages by road type. Real speeds vary a lot with season and road condition.
- Walking time uses straight-line distance, not real trails, and ignores climbing.
- Hospitals across the border in India and China are not counted.

## Credits

Hospitals and roads © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), via [Geofabrik](https://download.geofabrik.de/). District outlines from Chautari Atlas. Routing: OSRM. Map: deck.gl, H3, CARTO basemap. Code under the MIT License.
