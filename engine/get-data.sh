#!/bin/bash
# Downloads the engine and Seattle data. Skips files that are already here.
# Needs: brew install openjdk@25 osmium-tool
set -euo pipefail
cd "$(dirname "$0")"

get() { # get <file> <url>
  if [ -f "$1" ]; then echo "have $1"; return; fi
  echo "downloading $1"
  curl -fsSL --retry 3 -o "$1.part" "$2"
  mv "$1.part" "$1"
}

get otp-shaded-2.10.0.jar https://repo1.maven.org/maven2/org/opentripplanner/otp-shaded/2.10.0/otp-shaded-2.10.0.jar
get sound-transit.gtfs.zip https://www.soundtransit.org/GTFS-rail/40_gtfs.zip
get king-county-metro.gtfs.zip https://www.soundtransit.org/GTFS-KCM/google_transit.zip
get USGS_13_n48w123.tif https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n48w123/USGS_13_n48w123.tif

if [ -f seattle.osm.pbf ]; then
  echo "have seattle.osm.pbf"
else
  mkdir -p download
  get download/washington-latest.osm.pbf https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf
  osmium extract -b -122.46,47.40,-122.10,47.85 download/washington-latest.osm.pbf -o seattle.osm.pbf
fi
echo "Data ready. Next: engine/build.sh"
