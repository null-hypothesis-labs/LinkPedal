#!/bin/bash
# Runs on the server, as root. deploy/send.sh starts it. Safe to run again.
set -euo pipefail
domain="${1:-}" node=v24.24.0
export DEBIAN_FRONTEND=noninteractive
case "$(uname -m)" in aarch64) cpu=arm64 ;; x86_64) cpu=x64 ;; *) echo "Unknown processor: $(uname -m)"; exit 1 ;; esac

bash /opt/glyde/deploy/lock.sh

# 2 GB of the disk as spare memory. Without it, a tight moment on a 4 GB server got the trip engine killed. It is used only when memory runs out.
if [ -z "$(swapon --show --noheadings)" ]; then
  [ -e /swapfile ] || { fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; }
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
echo 'vm.swappiness=10' > /etc/sysctl.d/60-glyde.conf; sysctl -q vm.swappiness=10

apt-get update -q
apt-get install -yq openjdk-25-jre-headless curl xz-utils
if [ -n "$domain" ]; then # Caddy is what answers the outside
  if [ ! -e /etc/apt/sources.list.d/caddy-stable.list ]; then # from caddyserver.com/docs/install
    apt-get install -yq gnupg debian-keyring debian-archive-keyring apt-transport-https
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -q
  fi
  apt-get install -yq caddy
fi

if [ "$(/opt/node/bin/node --version 2>/dev/null)" != "$node" ]; then
  tmp="$(mktemp -d)"; cd "$tmp"
  curl -fsSO "https://nodejs.org/dist/$node/node-$node-linux-$cpu.tar.xz"
  curl -fsS "https://nodejs.org/dist/$node/SHASUMS256.txt" | grep " node-$node-linux-$cpu.tar.xz$" | sha256sum -c -
  rm -rf /opt/node.new; mkdir /opt/node.new
  tar -xJf "node-$node-linux-$cpu.tar.xz" -C /opt/node.new --strip-components=1
  rm -rf /opt/node "$tmp"; mv /opt/node.new /opt/node; cd /
fi

# The app runs as a user of its own that can change nothing but the list of Lime files.
id glyde >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin glyde
install -d -o glyde -g glyde /opt/glyde/engine/lime
cp /opt/glyde/deploy/glyde-engine.service /opt/glyde/deploy/glyde-web.service /etc/systemd/system/
if [ -n "$domain" ]; then
  sed "s/DOMAIN/$domain/" /opt/glyde/deploy/Caddyfile > /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
fi

# Oracle's Ubuntu keeps every port but SSH closed on the server itself. Its docs say to leave its own rules alone and not to use ufw.
if iptables -S INPUT | grep REJECT >/dev/null; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $port -j ACCEPT
  done
  if command -v netfilter-persistent >/dev/null; then netfilter-persistent save; else echo "Ports 80 and 443 are open until the next restart. Install iptables-persistent to keep them open."; fi
fi

systemctl daemon-reload
systemctl enable -q glyde-engine glyde-web
systemctl restart glyde-web glyde-engine
if [ -n "$domain" ]; then systemctl enable -q caddy; systemctl reload-or-restart caddy; fi

echo "Waiting for the trip engine to start"
trip='{"from":{"lat":47.6456,"lon":-122.3344},"to":{"lat":47.6097,"lon":-122.3422}}'
for _ in $(seq 60); do
  if curl -fsS -m 20 -H 'Content-Type: application/json' -d "$trip" http://127.0.0.1:3000/api/plan 2>/dev/null | grep '"minutes"' >/dev/null; then
    echo "GLYDE Link is running${domain:+ at https://$domain/}"; exit 0
  fi
  sleep 3
done
echo "It isn't planning trips yet. Look at: journalctl -u glyde-engine -u glyde-web -n 50"; exit 1
