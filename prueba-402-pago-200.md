# Prueba 402 → pago → 200 — proxy L402 en Termux

Proyecto: `~/l402-proxy`, puerto 8402, delante de OmniRoute en 20128.
Precio: 50 sats por petición. Plan B: Express + `@getalby/sdk` + `bolt11`,
token HMAC en memoria (no macaroon real). Estado: flujo completo aún sin
confirmar; falta probarlo con una `NWC_URL` real.

## Actualización 2026-12-01 — con el server.js nuevo de producción

Usa el `server.js` de `files/` (single-use HMAC, factura con expiry 300 s,
Redis, `/.well-known/l402.json`, `/health`). En Termux necesitas Redis
corriendo (si no, el proxy da 503 fail-closed, es lo esperado) y el `.env`
con `NWC_URL` real, `L402_SECRET`, `OMNIROUTE_URL` y `REDIS_URL`.

```bash
# En Termux, copiar el código nuevo a ~/l402-proxy y:
npm install   # instala las deps fijadas en package.json
node server.js
curl -s http://localhost:8402/health; echo
curl -s http://localhost:8402/.well-known/l402.json; echo
```

O usa el cliente de ejemplo, que guía los 3 pasos y prueba el replay:

```bash
PROXY_URL=http://localhost:8402 node cliente-ejemplo.js
# Te pedirá el preimage tras pagar; el replay con el mismo token debe dar 401.
```

Después de la prueba en Termux, el mismo código va al VPS con
`setup-vps.sh` + `docker-compose.yml` (proxy + Redis) y el túnel de
`cloudflared-config.yml`; solo cambia `BASE` a `https://<TU-DOMINIO>`.

## Antes de empezar (no pegues tu NWC_URL en ningún chat)

```bash
cd ~/l402-proxy
# .env debe tener la NWC_URL REAL (Alby Hub o Zeus), no el placeholder,
# y L402_SECRET para el HMAC. Nunca la compartas ni la subas a git.
grep -q "nostr+walletconnect://" .env && echo "NWC presente" || echo "FALTA NWC_URL real"
node -e "console.log(process.env.L402_SECRET ? 'L402_SECRET ok' : 'FALTA L402_SECRET')" 
# arranca el proxy (o con PM2 si ya lo usas) y verifica salud
curl -s http://localhost:8402/health; echo
curl -s http://localhost:20128/health || curl -s http://localhost:20128/ | head -c 200; echo
```

Si `GET /health` no existe en tu `server.js`, sáltate esa línea: lo importante
es que el puerto 8402 responda.

## Paso 1 — sin pago, debe dar 402 (usa POST, no GET)

La ruta solo está definida con POST; un `curl` sin `-X POST` da 404.

```bash
curl -i -X POST http://localhost:8402/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}'
```

Esperado: `HTTP 402`, cabecera `WWW-Authenticate: L402` y en el cuerpo una
factura Lightning (`invoice` / `payment_request`, bolt11) con su
`payment_hash`. Guarda la respuesta entera en un archivo, porque de ahí sale
el token/cabecera que hay que reenviar en el paso 3:

```bash
curl -s -X POST http://localhost:8402/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}' \
  > /tmp/resp402.json; cat /tmp/resp402.json
```

## Paso 2 — paga la factura (50 sats)

Págala desde tu wallet Lightning (Alby Hub / Zeus). Para pruebas, la faucet
de Alby da 10,000 sats de prueba. Anota el `preimage` que devuelve tu wallet
al pagar: el proxy valida que `SHA256(preimage)` coincida con el
`payment_hash` y consulta `nwc.lookupInvoice()`.

## Paso 3 — reintenta con la prueba de pago, debe dar 200

Usa **exactamente** el token y el formato de cabecera que devolvió el 402
en el paso 1 (en el Plan B es un token HMAC, no una macaroon clásica; no
invente el formato). Ejemplo de forma, ajústalo a lo que devolvió tu 402:

```bash
curl -i -X POST http://localhost:8402/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: L402 <TOKEN_DEL_402>:<PREIMAGE>" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}'
```

Esperado: `HTTP 200` con la respuesta reenviada desde OmniRoute (20128).
Si da 200, el flujo está confirmado de extremo a extremo.

## Si algo falla

| Síntoma | Causa probable | Qué revisar |
|---|---|---|
| 404 | petición GET, o ruta distinta | usa `-X POST` y la ruta real de tu `server.js` |
| 500 `Payment gateway error` | NWC placeholder, wallet sin fondos o sin conexión | `NWC_URL` real en `.env`, saldo, reinicia el proxy |
| 402 otra vez tras pagar | preimage incorrecto o factura aún no liquidada | `SHA256(preimage)` = `payment_hash`; espera y reintenta; revisa `lookupInvoice()` |
| 200 sin pagar / sin token | el middleware de pago no está en esa ruta | revisa que la ruta pase por el middleware L402 |
| No responde el 8402 | proxy caído | logs de `node server.js` o `pm2 logs` |

## Checklist de cierre

- [ ] 402 con factura de 50 sats y `payment_hash`
- [ ] Pago liquidado, preimage guardado
- [ ] Reintento con token → 200 desde OmniRoute
- [ ] `L402_SECRET` y `NWC_URL` solo en `.env`, fuera de git y del chat
