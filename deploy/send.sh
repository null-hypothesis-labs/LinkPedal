#!/bin/bash
# Puts GLYDE Link on a server, or updates it there. Run it on this Mac, after engine/build.sh:
#   deploy/send.sh ubuntu@203.0.113.5 example.com
# Without a domain, only the server itself can open the app. To see it on this Mac: ssh -L 3100:127.0.0.1:3000 ubuntu@203.0.113.5
# The server needs Ubuntu 24.04, 4 GB of memory, and ports 80 and 443 open. A domain has to point at it already.
# The maps and routes are built here and sent, since building needs more memory than running. Seattle only.
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -eq 1 ] || [ $# -eq 2 ] || { sed -n '3s/^# *//p' "$0"; exit 1; }
server="$1" domain="${2:-}" to="${1}:/opt/glyde"
[ -z "$domain" ] || [[ "$domain" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || { echo "That isn't a domain: $domain"; exit 1; }
for f in engine/graph.obj engine/otp-shaded-2.10.0.jar web/data/places.tsv web/data/map/far.json.gz web/data/parking.json web/data/stations.json; do
  [ -e "$f" ] || { echo "Missing $f. See the README for how to build it."; exit 1; }
done
export RSYNC_RSH="ssh -o StrictHostKeyChecking=accept-new"
$RSYNC_RSH "$server" 'command -v rsync >/dev/null || { sudo apt-get update -q; sudo apt-get install -yq rsync; }; sudo install -d -o "$USER" /opt/glyde /opt/glyde/engine /opt/glyde/web /opt/glyde/deploy'
engine/faster/build.sh
rsync -az --delete engine/faster/ "$to/engine/faster/"
rsync -az engine/start.sh engine/router-config.json engine/build-config.json engine/graph.obj engine/otp-shaded-2.10.0.jar "$to/engine/"
rsync -az --delete --exclude data/san-francisco --exclude node_modules --exclude test web/ "$to/web/"
rsync -az --delete deploy/ "$to/deploy/"
$RSYNC_RSH "$server" "sudo bash /opt/glyde/deploy/setup.sh $domain"
