#!/bin/bash
# Rebuilds graph.obj from the map, schedules and hills. Run after new data arrives.
set -euo pipefail
cd "$(dirname "$0")"
JAVA="${JAVA:-/opt/homebrew/opt/openjdk@25/bin/java}"
exec "$JAVA" -Xmx6G -jar otp-shaded-2.10.0.jar --build --save .
