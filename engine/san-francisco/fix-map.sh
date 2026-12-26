#!/bin/bash
# Lets a bike through BART's stations on the map. Used by get-data.sh: fix-map.sh <map in> <map out>
# - The ways past the fare gates are marked “permit” only, so the engine kept out.
# - BART allows bikes on escalators, except ten narrow ones, which aren't told apart here: https://www.bart.gov/guide/bikes/bikeRules
#   The engine never takes a bike on one, so they count as stairs.
# - joins.opl adds what is missing at two stations. Rockridge: the elevator from College Avenue to the platform, placed by BART's own
#   description, so it is approximate. Montgomery Street: the hall between the street elevator and the platform elevator.
# - It counts one light at each junction, see one-light.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
opened="$2.opened.pbf"
"$here/../one-light.sh" "$1" | awk '
  /access=permit/ && (/highway=elevator/ || /indoor=yes/ || /railway=platform/ || /railway=subway_entrance/) { gsub(/access=permit/, "access=yes") }
  /highway=steps/ { gsub(/conveying=/, "was_conveying=") }
  { print }' | osmium cat --no-progress -F opl - -o "$opened" --overwrite
osmium merge --no-progress "$opened" "$here/joins.opl" -o "$2" --overwrite
rm "$opened"
