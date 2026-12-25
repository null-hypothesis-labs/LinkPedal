#!/bin/bash
# Starts the routing engine. Test map: http://localhost:8080/  Stop with Control-C.
# Optional: engine/start.sh 8081 uses another port.
set -euo pipefail
cd "$(dirname "$0")"
JAVA="${JAVA:-/opt/homebrew/opt/openjdk@25/bin/java}"
exec "$JAVA" -Xmx4G -jar otp-shaded-2.10.0.jar --load --port "${1:-8080}" .
