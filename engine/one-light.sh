#!/bin/bash
# Counts one traffic light at each junction. Prints the map as text, for a city's own script to work on: one-light.sh <map in>
# The engine makes a rider wait 15 seconds at every light on the map. A junction has one for the road and one for each crosswalk, so riding
# straight through cost 45 seconds, and it went four blocks around to miss a main street. Here a crosswalk's light goes when the road has its own.
set -euo pipefail
lights=$(mktemp); trap 'rm -f "$lights"' EXIT
osmium tags-filter --no-progress -R "$1" n/highway=traffic_signals -f opl -o - | sed -E 's/.* x([^ ]*) y([^ ]*).*/\1 \2/' > "$lights"
osmium cat --no-progress "$1" -f opl | awk -v lights="$lights" '
  function cell(x, y) { return int((x + 180) / 0.0005) "," int(y / 0.00035) } # about 40 metres
  BEGIN { while ((getline line < lights) > 0) { split(line, at, " "); for (i = -1; i <= 1; i++) for (j = -1; j <= 1; j++) lit[cell(at[1] + i * 0.0005, at[2] + j * 0.00035)] = 1 } }
  /^n/ && /[T,]crossing=traffic_signals/ && !/[T,]highway=traffic_signals/ {
    match($0, / x[^ ]+/); x = substr($0, RSTART + 2, RLENGTH - 2); match($0, / y[^ ]+/); y = substr($0, RSTART + 2, RLENGTH - 2)
    if (cell(x, y) in lit) sub(/crossing=traffic_signals/, "crossing=marked")
  }
  { print }'
