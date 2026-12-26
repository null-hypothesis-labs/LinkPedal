#!/bin/bash
# Rebuilds graph.obj from the map, schedules and hills. Run after new data arrives.
# Seattle by default. For San Francisco: CITY=san-francisco engine/build.sh
set -euo pipefail
cd "$(dirname "$0")"
folder="${CITY:-seattle}"; [ "$folder" = seattle ] && folder=.
export LIME_FILES="${PWD// /%20}/lime" # router-config.json names it, so building needs it too
JAVA="${JAVA:-/opt/homebrew/opt/openjdk@25/bin/java}"
exec "$JAVA" -Xmx6G -jar otp-shaded-2.10.0.jar --build --save "$folder"
