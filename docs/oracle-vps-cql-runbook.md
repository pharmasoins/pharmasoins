# Oracle VPS (`ca-montreal-1`) + CQL (`direct.api.cql.ca`) Operator Runbook

This runbook completes the sovereign Canadian AI inference cutover for **Pharmasoins**:
`Pharmacy Browser (QC) → Oracle VPS ca-montreal-1 (Caddy TLS 1.3 + Node.js proxy on 127.0.0.1:8787) → https://direct.api.cql.ca/v1 (BC direct non-Cloudflare ZDR)`.

Existing Oracle VPS services (`dkg.service`, `pharmasoins-mcp.service` on `127.0.0.1:27133`, `pharmasoins-mcp-tunnel.service`, and SSH `22/tcp`) are left untouched.

## 1. Three Manual Operator Steps

1. **OCI VCN Security List (TCP 80 & 443 Ingress):**
   In Oracle Cloud Console → *Networking → Virtual Cloud Networks → Subnet → Security List*, add stateless=false Ingress Rules:
   - Source `0.0.0.0/0`, Protocol `TCP`, Destination Port `80` (ACME Let's Encrypt HTTP-01)
   - Source `0.0.0.0/0`, Protocol `TCP`, Destination Port `443` (TLS 1.3 API traffic)
   Keep SSH `22/tcp` intact.

2. **DNS `A` Record — Strictly DNS-Only (Grey Cloud):**
   In Cloudflare DNS (or your DNS registrar) for `pharmasoins.ca`:
   - Type: `A`
   - Name: `api` (`api.pharmasoins.ca`)
   - Value: your Oracle `ca-montreal-1` public IPv4 address
   - Proxy status: **DNS-Only (Grey Cloud)** — NEVER Orange Cloud / Cloudflare-proxied!

3. **Populate `/etc/pharmasoins/proxy.env` (`CQL_API_KEY`):**
   Copy `deploy/oracle-vps/proxy.env.example` to `/etc/pharmasoins/proxy.env` (`root:pharmasoins`, `chmod 0640`), set `CQL_API_KEY=...`, and restart:
   ```bash
   sudo chown root:pharmasoins /etc/pharmasoins/proxy.env
   sudo chmod 0640 /etc/pharmasoins/proxy.env
   sudo systemctl restart pharmasoins-proxy
   ```

## 2. Parallel Legal Action
- Email `privacy@cql.ca` to request CQL's signed corporate ownership pack and Law 25 / LRSSS art. 77 DPA, and archive it privately outside Git.

## 3. Verification Commands (Gates 4 & 5)
```bash
# Gate 4 — Zero-log / ZDR sentinel audit (on Oracle VPS, expect 0 matches)
sudo journalctl -u pharmasoins-proxy -u caddy --since "10 minutes ago" | grep -i "PHARMASOINS_ZDR_SENTINEL_84729"
sudo grep -rn "PHARMASOINS_ZDR_SENTINEL_84729" /var/log/ /var/lib/pharmasoins/ /tmp/ 2>/dev/null

# Gate 5 — Direct DNS & non-Cloudflare TLS check (external machine)
dig +short api.pharmasoins.ca
curl -vI https://api.pharmasoins.ca/health   # expect HTTP 200, Caddy + Let's Encrypt, NO cf-ray

# Gate 5 — Upstream direct Canadian host check (on Oracle VPS)
dig +short direct.api.cql.ca
```

## 4. Offline Local Protocols (Graceful Degradation)
- If CQL is unreachable or the budget circuit breaker triggers (`503 ai-budget-exceeded`), the dashboard keeps all deterministic local Quebec clinical protocols usable offline with zero patient data loss.
