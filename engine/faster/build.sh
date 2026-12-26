#!/bin/bash
# Compiles the classes here, when they aren't yet or have changed. Needs javac next to the java given, or does nothing.
set -euo pipefail
cd "$(dirname "$0")"
javac="$(dirname "${1:-/opt/homebrew/opt/openjdk@25/bin/java}")/javac"
if [ ! -x "$javac" ] || { [ -d classes ] && [ -z "$(find . -name '*.java' -newer classes)" ]; }; then exit 0; fi
rm -rf classes
"$javac" -d classes -cp ../otp-shaded-2.10.0.jar ./*.java
