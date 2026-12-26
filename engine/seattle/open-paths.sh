#!/bin/bash
# Gets Seattle's map ready for riding: opens its paved foot paths, and counts one light at each junction (see one-light.sh). Used by get-data.sh: open-paths.sh <map in> <map out>
# The engine keeps bikes off every foot path without a bike tag, so it went half a mile around to leave an apartment complex or cross a campus.
# Seattle allows bikes on sidewalks and public paths if they yield to people walking: https://seattle.gov/transportation/projects-and-programs/programs/bike-program/rules-of-the-road
# Left closed: paths with any bike rule on the map (such as “dismount”), private, indoor, unpaved, steep-trail or narrow ones, and sidewalks beside a street.
# surface=mud isn't true. It makes the engine rate them half as good again as it would, so a rider stays on a calm street when that's about as short.
# opened=yes marks them, so the page doesn't grade them as bike paths (see grade in web/lib/streets.mjs).
set -euo pipefail
"$(dirname "$0")/../one-light.sh" "$1" | awk '
  /^w/ && /[T,]highway=footway/ && !/[T,]bicycle=/ && !/[T,]footway=(sidewalk|crossing|traffic_island|access_aisle)/ \
    && !/[T,](access|foot)=(private|no|permit|customers)/ && !/[T,](indoor|level|informal|sac_scale|trail_visibility|fee)=/ && !/[T,](area|conveying)=yes/ && !/[T,]wheelchair=no/ \
    && !/[T,]width=(0|1)(\.[0-4][0-9]*)?[, ]/ && !/[T,]tunnel=building_passage/ \
    && !/[T,]surface=(unpaved|gravel|fine_gravel|dirt|ground|earth|grass|grass_paver|sand|mud|compacted|pebblestone|woodchips|wood_chips|rock|stepping_stones|metal|clay)/ {
      gsub(/,surface=[^, ]*/, ""); sub(/ Tsurface=[^, ]*,/, " T"); sub(/ T/, " Tbicycle=yes,opened=yes,surface=mud,") }
  { print }' | osmium cat --no-progress -F opl - -f pbf -o "$2" --overwrite
