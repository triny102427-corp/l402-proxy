# L402 Lightning Proxy — OmniRoute

Proxy L402 en Node.js/Express delante de OmniRoute. Los agentes pagan **50 sats por petición** en Lightning y reintentan con el token para obtener 200.

## Estado — 2026-12-09

- Flujo **402 → pago → 200 confirmado** en Termux, en local y en público por Cloudflare Tunnel (quick tunnel).
- **Versión de producción confirmada en Termux 2026-12-09 ~03:09 CST:** 402 con `payment_hash` válido, pago 50 sats (preimage `8c5ab75a...`), 200 `gpt-6-luna`, 29 tokens, respuesta `pong`, replay 401 `token_already_spent`. Registrado en Sheets, Ledger fila 6.
- **Bug corregido 2026-12-09:** `bolt11.decode(invoice).payment_hash` es `undefined` en bolt11 1.4.2; el hash está en `.tagsObject.payment_hash`. Sin ese fix los tokens salían sin `ph` y el reintento daba `token_malformed`.
- **Fix dotenv 2026-12-09:** `server.js` no cargaba `.env` bajo PM2 en Termux; se añadió `dotenv` 16.4.5 (`import "dotenv/config"`).
- Prueba pública externa: `gpt-6-luna`, 25 tokens, respuesta `pong`, estado 200, registrado en Google Sheets.
- OmniRoute: **3.8.55** confirmada (`npx -y omniroute@latest --version`). Pin de despliegue: `cheaperinference/omniroute:3.8.55` por tag exacto y digest al desplegar, nunca `latest`.
- Token: HMAC de un solo uso, TTL 300 s, ligado a `payment_hash` + ruta + monto. Verificación: HMAC + `sha256(preimage)` + `lookupInvoice` liquidado + `spendOnce` atómico en Redis.
- Nada desplegado aún en VPS con túnel nombrado. La URL de trycloudflare.com es temporal y cambia en cada reinicio.

## Archivos

- `server.js` — proxy de producción (Express, fail-closed 503 sin Redis/NWC, `/.well-known/l402.json`, `/health`, `/health/live`, `/health/ready`)
- `package.json` — deps fijadas: `@getalby/sdk` 5.1.2, `bolt11` 1.4.2, `express` 4.22.3, `redis` 4.7.1
- `redis-store.js` — spent hashes, challenge reutilizado, rate limit
- `cliente-ejemplo.js` — cliente de prueba 402 → pago → 200 + replay (esperado 401)
- `Dockerfile`, `docker-compose.yml` — proxy + Redis 7, `cloudflared` opcional, OmniRoute comentado por defecto
- `setup-vps.sh`, `cloudflared-config.yml`, `.env.example` — despliegue VPS + Cloudflare Tunnel
- `despliegue-produccion.md` — plan completo, incl. CVE-2026-88062
- `prueba-402-pago-200.md` — test kit
- `stub-omniroute.js` — stub para probar solo la capa de pago
- `rebuild-sharp-termux.md` — rebuild de sharp en Termux (solo laboratorio)

## Configuración

Copiar `.env.example` a `.env` en el servidor y rellenar ahí. Nunca subir `.env` a git ni pegar sus valores en chat.

Variables obligatorias: `NWC_URL` (receive-only, Alby Hub o Zeus), `L402_SECRET` (32 bytes, `openssl rand -hex 32`), `OMNIROUTE_URL`, `PORT=8402`, `PRICE_SATS=50`, `TOKEN_TTL_S=300`, `REDIS_URL`.

## Despliegue VPS (recomendado)

```bash
git clone https://github.com/<TU-USUARIO>/l402-proxy.git ~/l402-proxy
cd ~/l402-proxy
cp .env.example .env
nano .env
docker buildx imagetools inspect cheaperinference/omniroute:3.8.55
docker compose up -d --build
curl -s http://localhost:8402/health
```

Túnel nombrado:
```bash
cloudflared tunnel login
cloudflared tunnel create l402-proxy
cloudflared tunnel route dns l402-proxy <TU-DOMINIO>
```

## Seguridad

- CVE-2026-88062 (CVSS 9.5): afecta OmniRoute ≤3.8.50. Nada en 3.8.50 o anterior al VPS.
- Antes del primer arranque: `requireLogin` con contraseña de gestión (nunca `CHANGEME`), `STORAGE_ENCRYPTION_KEY`, `OMNIROUTE_SERVER_HOST=127.0.0.1`.
- El túnel expone solo el proxy en 8402, nunca 20128 ni `/api/acp/*`.
- Logs sin tokens, preimages, facturas completas, `NWC_URL` ni `L402_SECRET`.
