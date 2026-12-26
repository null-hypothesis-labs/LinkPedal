#!/bin/bash
# Starts the routing engine. Test map: http://localhost:8080/  Stop with Control-C.
# Optional: engine/start.sh 8090 uses another port.
# Only this computer can reach it; the web app asks it for everyone else. HEAP=2G gives it less memory than 4 GB.
# Seattle by default. For San Francisco, on port 8081: CITY=san-francisco engine/start.sh
set -euo pipefail
cd "$(dirname "$0")"
JAVA="${JAVA:-/opt/homebrew/opt/openjdk@25/bin/java}"
# Our own versions of three of the engine's classes. Two make bike searches 4 to 5 times faster, one remembers the stops in reach for a few seconds. See engine/faster. A server gets them ready made.
faster/build.sh "$JAVA"
OTP=(-cp faster/classes:otp-shaded-2.10.0.jar org.opentripplanner.standalone.OTPMain --load --bindAddress 127.0.0.1)
if [ "${CITY:-seattle}" != seattle ]; then
  exec "$JAVA" -Xmx"${HEAP:-4G}" "${OTP[@]}" --port "${1:-8081}" "$CITY"
fi
# Most Limes stand on a sidewalk. The engine knows a bike can be walked off it but not a scooter, so it passed by nearly every scooter there.
# It gets them all as bikes here, with the real kind as the name. Where they are comes from the web app, every minute (see web/lib/limes.mjs).
export LIME_FILES="$PWD/lime"
mkdir -p "$LIME_FILES"
LIME=https://data.lime.bike/api/partners/v2/gbfs/seattle
cat > lime/gbfs.json <<END
{"last_updated":1,"ttl":86400,"version":"2.2","data":{"en":{"feeds":[
  {"name":"system_information","url":"$LIME/system_information"},
  {"name":"free_bike_status","url":"${WEB:-http://localhost:3000}/limes/engine"},
  {"name":"geofencing_zones","url":"$LIME/geofencing_zones"},
  {"name":"vehicle_types","url":"file://${LIME_FILES// /%20}/vehicle_types.json"}]}}}
END
cat > lime/vehicle_types.json <<END
{"last_updated":1,"ttl":86400,"version":"2.2","data":{"vehicle_types":[
  {"vehicle_type_id":"1","form_factor":"bicycle","propulsion_type":"electric","max_range_meters":24140,"name":"scooter"},
  {"vehicle_type_id":"2","form_factor":"bicycle","propulsion_type":"electric","max_range_meters":40233,"name":"scooter"},
  {"vehicle_type_id":"3","form_factor":"bicycle","propulsion_type":"electric_assist","max_range_meters":85000,"name":"bike"},
  {"vehicle_type_id":"4","form_factor":"bicycle","propulsion_type":"human","name":"bike"}]}}
END
export LIME_FILES="${LIME_FILES// /%20}"
exec "$JAVA" -Xmx"${HEAP:-4G}" "${OTP[@]}" --port "${1:-8080}" .
