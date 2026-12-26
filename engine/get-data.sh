#!/bin/bash
# Downloads the engine and one city's data. Skips files that are already here.
# Seattle by default. For San Francisco: CITY=san-francisco engine/get-data.sh
# Needs: brew install openjdk@25 osmium-tool
set -euo pipefail
cd "$(dirname "$0")"
CITY="${CITY:-seattle}"

get() { # get <file> <url>
  if [ -f "$1" ]; then echo "have $1"; return; fi
  echo "downloading $1"
  curl -fsSL --retry 3 -o "$1.part" "$2"
  mv "$1.part" "$1"
}
map() { # map <file> <box> <region on Geofabrik>
  if [ -f "$1" ]; then echo "have $1"; return; fi
  mkdir -p download
  get "download/$(basename "$3")" "https://download.geofabrik.de/north-america/us/$3"
  osmium extract -b "$2" "download/$(basename "$3")" -o "$1"
}
hills() { get "$1/USGS_13_$2.tif" "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/$2/USGS_13_$2.tif"; }

get otp-shaded-2.10.0.jar https://repo1.maven.org/maven2/org/opentripplanner/otp-shaded/2.10.0/otp-shaded-2.10.0.jar
case "$CITY" in
  seattle)
    get sound-transit.gtfs.zip https://www.soundtransit.org/GTFS-rail/40_gtfs.zip
    get king-county-metro.gtfs.zip https://www.soundtransit.org/GTFS-KCM/google_transit.zip
    hills . n48w123
    map download/seattle-as-mapped.osm.pbf -122.46,47.40,-122.10,47.85 washington-latest.osm.pbf
    [ -f seattle.osm.pbf ] || seattle/open-paths.sh download/seattle-as-mapped.osm.pbf seattle.osm.pbf ;;
  san-francisco)
    # This is the newest schedule, which may start a few weeks from now. The one for today is on https://www.bart.gov/schedules/developers/gtfs
    get san-francisco/bart.gtfs.zip https://www.bart.gov/dev/schedules/google_transit.zip
    hills san-francisco n38w123
    map download/san-francisco-as-mapped.osm.pbf -122.53,37.58,-122.04,37.95 california/norcal-latest.osm.pbf
    [ -f san-francisco/san-francisco.osm.pbf ] || san-francisco/fix-map.sh download/san-francisco-as-mapped.osm.pbf san-francisco/san-francisco.osm.pbf ;;
  *) echo "No city called $CITY"; exit 1 ;;
esac
echo "Data ready. Next: engine/build.sh"
