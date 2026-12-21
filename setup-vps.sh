#!/usr/bin/env bash
# setup-vps.sh — VPS Ubuntu/Debian: Docker + proxy L402 + Redis + Cloudflare Tunnel
# Uso en el VPS (NO aquí, NO en Termux):
#   bash setup-vps.sh
# Antes: tener el repo del proxy clonado en ~/l402-proxy con server.js,
# package.json, redis-store.js, cliente-ejemplo.js, Dockerfile,
# docker-compose.yml y .env rellenado EN EL VPS (NWC_URL, L402_SECRET,
# OMNIROUTE_URL, PUBLIC_URL, TUNNEL_TOKEN). Sin valores reales en este script.
set -euo pipefail
cd ~/l402-proxy

echo "== 1. Docker =="
sudo apt update && sudo apt install -y docker.io docker-compose-plugin curl wget
sudo usermod -aG docker "$USER" || true

echo "== 2. Levantar proxy + Redis =="
# sudo aquí porque el grupo docker del paso 1 solo aplica tras cerrar
# sesión y volver a entrar; sin sudo, docker compose fallaría con
# permiso denegado en esta misma ejecución.
sudo docker compose up -d --build
sudo docker compose ps
sleep 5
curl -s http://localhost:8402/health; echo
curl -s http://localhost:8402/health/ready; echo

echo "== 3. Cloudflare Tunnel =="
# Instalar cloudflared (paquete .deb oficial, según la distro del VPS)
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt update && sudo apt install -y cloudflared
# Crear el túnel y la ruta DNS (una sola vez; el token va en .env):
#   cloudflared tunnel login
#   cloudflared tunnel create l402-proxy
#   cloudflared tunnel route dns l402-proxy <TU-DOMINIO>
# El servicio cloudflared de docker-compose.yml usa TUNNEL_TOKEN de .env.
# Si prefieres systemd en el host, usa config.yml (ver cloudflared-config.yml).

echo "== 4. Verificación pública (con el dominio ya enrutado) =="
echo "curl -s https://<TU-DOMINIO>/health"
echo "Luego: prueba 402 -> pago -> 200 (ver prueba-402-pago-200.md, con BASE=https://<TU-DOMINIO>)"
echo "Listo. Revisa: docker compose logs -f proxy"
