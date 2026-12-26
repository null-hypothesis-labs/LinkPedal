#!/bin/bash
# Locks the server down. Runs on the server, as root; setup.sh starts it. Safe to run again.
# It needs no domain, so it can run on a new server before the app is there:
#   ssh ubuntu@203.0.113.5 'sudo bash -s' < deploy/lock.sh
set -euo pipefail
{ # read to the end before anything runs, since the script itself may come in over ssh
export DEBIAN_FRONTEND=noninteractive

# Only keys get in: no passwords, and nobody signs in as root. Checked first, so this can't shut its own owner out.
home="$(getent passwd "${SUDO_USER:-}" | cut -d: -f6)"
[ -n "$home" ] && [ -s "$home/.ssh/authorized_keys" ] || { echo "No key found for ${SUDO_USER:-this user}. Sign-in left as it was."; exit 1; }
cat > /etc/ssh/sshd_config.d/00-glyde.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
CONF
sshd -t || { rm /etc/ssh/sshd_config.d/00-glyde.conf; echo "Sign-in settings refused, so they were taken out again."; exit 1; }
systemctl try-reload-or-restart ssh

# Security updates go in by themselves. A restart, when one needs it, is at 11:00 UTC: 3 or 4 in the morning in Seattle.
apt-get update -q
apt-get install -yq unattended-upgrades
cat > /etc/apt/apt.conf.d/52glyde <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "11:00";
CONF
systemctl enable -q --now unattended-upgrades
apt-get upgrade -yq

# File sharing over the network, on in some Ubuntu images. Nothing here uses it.
for unit in rpcbind.socket rpcbind.service; do systemctl disable -q --now "$unit" 2>/dev/null || true; done

echo "Locked. Open to the outside:"
ss -Htuln | awk '$5 !~ /^(127\.|\[::1\])/ { print "  " $1, $5 }' | sort -u
exit 0; }
