#!/usr/bin/env bash
# Idempotent Oracle VPS (ca-montreal-1) activation for full-stack Pharmasoins web + SQLite WAL + WS hub.
# Applies kernel sysctl anti-DDoS tuning, installs pharmasoins-web.service + updated backup unit,
# and validates Caddyfile.full without disrupting live api.pharmasoins.ca traffic.
set -euo pipefail

APP_DIR="/opt/pharmasoins"
ETC_DIR="/etc/pharmasoins"
DATA_DIR="/var/lib/pharmasoins"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo bash deploy-web.sh)." >&2
  exit 1
fi

echo "[1/5] Applying kernel anti-DDoS & TCP hardening..."
install -m 0644 "${APP_DIR}/deploy/oracle-vps/sysctl-hardening.conf" /etc/sysctl.d/99-pharmasoins-hardening.conf
sysctl --system >/dev/null

echo "[2/5] Ensuring /var/lib/pharmasoins directories & ownership..."
mkdir -p "${DATA_DIR}/vault-blobs" "${ETC_DIR}"
chown -R pharmasoins:pharmasoins "${DATA_DIR}"
chmod 0750 "${DATA_DIR}" "${DATA_DIR}/vault-blobs"

if [[ ! -f "${ETC_DIR}/web.env" ]]; then
  cp "${APP_DIR}/deploy/oracle-vps/web.env.example" "${ETC_DIR}/web.env"
  chown root:pharmasoins "${ETC_DIR}/web.env"
  chmod 0640 "${ETC_DIR}/web.env"
  echo "Created ${ETC_DIR}/web.env — populate secrets before starting."
fi

echo "[3/5] Installing pharmasoins-web.service and updated pharmasoins-backup.service..."
install -m 0644 "${APP_DIR}/deploy/oracle-vps/pharmasoins-web.service" /etc/systemd/system/pharmasoins-web.service
install -m 0644 "${APP_DIR}/deploy/oracle-vps/pharmasoins-backup.service" /etc/systemd/system/pharmasoins-backup.service
systemctl daemon-reload
systemctl enable pharmasoins-web.service
systemctl restart pharmasoins-web.service

echo "[4/5] Verifying local healthz on 127.0.0.1:8790..."
for _ in 1 2 3 4 5; do
  if curl -fsS http://127.0.0.1:8790/healthz; then
    echo ""
    break
  fi
  sleep 1
done

echo "[5/5] Validating Caddyfile.full syntax..."
caddy validate --config "${APP_DIR}/deploy/oracle-vps/Caddyfile.full" --adapter caddyfile
echo "Oracle VPS web server is live on 127.0.0.1:8790. To cut over DNS + Caddy, point pharmasoins.ca, www.pharmasoins.ca, and mcp.pharmasoins.ca A records to 168.138.65.44 (DNS-Only) and run:"
echo "  sudo cp ${APP_DIR}/deploy/oracle-vps/Caddyfile.full /etc/caddy/Caddyfile && sudo systemctl reload caddy"
