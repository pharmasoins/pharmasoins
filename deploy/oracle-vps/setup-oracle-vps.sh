#!/usr/bin/env bash
# Idempotent Oracle Cloud Ubuntu ARM64 (ca-montreal-1) provisioning for Pharmasoins AI proxy + Caddy.
# Safe to re-run: preserves SSH (22/tcp), existing ufw rules, dkg.service, and pharmasoins-mcp.service.
set -euo pipefail

APP_DIR="/opt/pharmasoins"
ETC_DIR="/etc/pharmasoins"
DATA_DIR="/var/lib/pharmasoins"
ENV_FILE="${ETC_DIR}/proxy.env"
SERVICE_SRC="${APP_DIR}/deploy/oracle-vps/pharmasoins-proxy.service"
CADDY_SRC="${APP_DIR}/deploy/oracle-vps/Caddyfile"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo bash setup-oracle-vps.sh)." >&2
  exit 1
fi

echo "[1/6] Checking Node.js (>= 22 LTS)..."
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [[ "${NODE_MAJOR}" -ge 22 ]]; then
    echo "Node.js v$(node -v) already installed — keeping existing runtime."
    NEED_NODE=0
  fi
fi
if [[ "${NEED_NODE}" -eq 1 ]]; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi

echo "[2/6] Checking Caddy (official apt repo)..."
if ! command -v caddy >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy
else
  echo "Caddy already installed: $(caddy version)"
fi

echo "[3/6] Creating dedicated system user and directories..."
if ! id -u pharmasoins >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin pharmasoins
fi
mkdir -p "${APP_DIR}" "${ETC_DIR}" "${DATA_DIR}"
chown root:pharmasoins "${ETC_DIR}"
chmod 0750 "${ETC_DIR}"
chown pharmasoins:pharmasoins "${DATA_DIR}"
chmod 0750 "${DATA_DIR}"

if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${APP_DIR}/deploy/oracle-vps/proxy.env.example" "${ENV_FILE}"
  chown root:pharmasoins "${ENV_FILE}"
  chmod 0640 "${ENV_FILE}"
  echo "Created template ${ENV_FILE} — populate CQL_API_KEY before starting pharmasoins-proxy."
fi

echo "[4/6] Configuring firewall safely (preserving SSH 22/tcp)..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -qi "Status: active"; then
  # UFW is active (do NOT flush chains or touch 22/tcp).
  ufw allow 80/tcp comment 'Caddy ACME HTTP'
  ufw allow 443/tcp comment 'Caddy TLS 1.3'
  echo "UFW updated: allowed 80/tcp and 443/tcp alongside existing rules."
elif command -v iptables >/dev/null 2>&1; then
  # Legacy Oracle Ubuntu images ship default REJECT rules in /etc/iptables/rules.v4.
  for PORT in 80 443; do
    if ! iptables -C INPUT -p tcp --dport "${PORT}" -m state --state NEW -j ACCEPT >/dev/null 2>&1; then
      REJECT_LINE="$(iptables -L INPUT --line-numbers -n | awk '/REJECT/{print $1; exit}')"
      if [[ -n "${REJECT_LINE}" ]]; then
        iptables -I INPUT "${REJECT_LINE}" -p tcp --dport "${PORT}" -m state --state NEW -j ACCEPT
      else
        iptables -A INPUT -p tcp --dport "${PORT}" -m state --state NEW -j ACCEPT
      fi
    fi
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save
  fi
  echo "iptables updated: opened TCP 80 and 443 before REJECT (SSH 22 preserved)."
fi

echo "[5/6] Checking ports 80/443 and installing systemd + Caddy configs..."
if ss -tlnp 2>/dev/null | grep -E ':(80|443)\s' | grep -vq 'caddy'; then
  echo "WARNING: Another process is already listening on port 80 or 443:" >&2
  ss -tlnp | grep -E ':(80|443)\s' >&2
fi

if [[ -f /etc/caddy/Caddyfile ]] && ! cmp -s "${CADDY_SRC}" /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%Y%m%d%H%M%S)"
fi
cp "${CADDY_SRC}" /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile

cp "${SERVICE_SRC}" /etc/systemd/system/pharmasoins-proxy.service
systemctl daemon-reload
systemctl enable pharmasoins-proxy.service caddy.service

echo "[6/6] Starting services..."
if grep -qE '^CQL_API_KEY=.+' "${ENV_FILE}" && ! grep -q 'REPLACE_WITH_REAL_KEY' "${ENV_FILE}"; then
  systemctl restart pharmasoins-proxy.service
  echo "pharmasoins-proxy.service restarted."
else
  echo "SKIPPED starting pharmasoins-proxy.service: set real CQL_API_KEY in ${ENV_FILE} first."
fi
systemctl reload caddy.service || systemctl restart caddy.service

echo ""
echo "OPERATOR REMINDERS:"
echo "  1. OCI Console -> VCN -> Security List -> Add Ingress Rules for TCP 80 and TCP 443 from 0.0.0.0/0."
echo "  2. DNS -> A record for api.pharmasoins.ca -> Oracle ca-montreal-1 IP set to DNS-Only (Grey Cloud, NO Cloudflare proxy)."
echo "  3. Populate ${ENV_FILE} with CQL_API_KEY (chmod 640, root:pharmasoins), then: systemctl restart pharmasoins-proxy"
echo "  4. Email privacy@cql.ca to obtain signed corporate ownership pack + Law 25 / LRSSS art. 77 DPA."
