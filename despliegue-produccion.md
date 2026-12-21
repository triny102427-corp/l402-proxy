# Despliegue de producción — proxy L402 delante de OmniRoute

**Fecha del plan:** 2026-11-30
**Estado 2026-12-09:** el flujo 402 → pago → 200 ya está confirmado en Termux, en local y en público por trycloudflare.com (50 sats, gpt-6-luna, 200). Lo que sigue sin hacerse es **desplegarlo en VPS con túnel nombrado**: no hay VPS ni dominio conectados. El pin de OmniRoute se mueve a **3.8.55**, confirmada el 2026-12-09.

**Decisión base (de la guía `l402-vs-x402`):** L402 es el riel primario para
50 sats por petición. x402 queda como segunda vía futura, solo si un comprador
real pide pagar en USDC. No se reemplaza L402 por x402.

## 0. Bloqueo de seguridad — CVE-2026-88062 (actualizado 2026-12-02)

**No desplegar OmniRoute en el VPS sin pasar primero por esta sección.**
CVE-2026-88062 / GHSA-hf57-cqmx-p4gr, CVSS 4.0 9.5, publicado el 10 de
septiembre de 2026: RCE sin autenticación por `POST /api/acp/agents`, que
aceptaba `binary` y `versionCommand` del atacante y los ejecutaba con
`execFileSync`. Explotable sin credenciales cuando el login está apagado o
durante el arranque sin contraseña de gestión. Parche: PR #11028.

- **Versiones afectadas:** GitHub Advisory lista hasta la **3.8.50**
  (el proyecto dice que la 3.8.49 lo corrige; NVD, en su revisión del 30 de
  septiembre de 2026, no listaba versión corregida). Usar **≤ 3.8.50 como
  límite conservador**: nada en 3.8.50 o anterior va al VPS.
- **Versión mínima: 3.8.52 o posterior, por tag exacto y por digest en
  Docker si es posible, nunca `latest`.** Última confirmada: **3.8.55, del
  6 de diciembre de 2026** (confirmada en Termux el 2026-12-09 con
  `npx -y omniroute@latest --version` → 3.8.55, y esa corrida respondió
  200 a la prueba pagada). Pin de despliegue: `cheaperinference/omniroute:3.8.55`.
  Verificar en GitHub Releases antes de desplegar por si ya hay una
  posterior; 3.8.52 también cubre otros dos CVE altos de ese rango
  (CVE-2026-116634 y CVE-2026-118984, ambos antes de la 3.8.52).
- **Imagen Docker oficial (cambio desde 2026-11-16/17):**
  `cheaperinference/omniroute:3.8.55` — `diegosouzapw/omniroute` sigue
  publicada pero ya no es la oficial; las instalaciones nuevas desde el
  18-11-2026 tiran de `cheaperinference/omniroute`. También existe
  `ghcr.io/cheaper-inference/omniroute`. El digest sha256 no se pudo
  obtener por búsqueda web: tomarlo en el momento del
  despliegue con `docker buildx imagetools inspect
  cheaperinference/omniroute:3.8.55` y pinchar
  `cheaperinference/omniroute:3.8.55@sha256:<digest>`.
- **Antes del primer arranque:** activar el login (`requireLogin`) y poner
  una contraseña de gestión, nunca `CHANGEME`; fijar
  `STORAGE_ENCRYPTION_KEY`.
- **Red:** OmniRoute solo en loopback
  (`OMNIROUTE_SERVER_HOST=127.0.0.1`). Cloudflare Tunnel expone solo el
  proxy L402 en el 8402, **nunca** el 20128 ni `/api/acp/*`.
- **Primero, revisar qué versión hay instalada ahora** (en Termux y en
  cualquier imagen ya descargada): si es ≤ 3.8.50, no exponerla ni
  probarla en red; actualizar antes de la prueba 402 → pago → 200.

## 1. Arquitectura objetivo

```
Agente de IA (cliente)
  │  POST /v1/chat/completions
  │  sin pago → 402 + factura bolt11 (50 sats)
  │  con pago → Authorization: L402 <token>:<preimage> → 200
  ▼
Cloudflare Tunnel (HTTPS, dominio público)
  ▼
Proxy L402 — Node.js / Express, puerto 8402 (Docker)
  ├─ NWC receive-only → Alby Hub / Zeus (makeInvoice, lookupInvoice)
  ├─ Redis → spent hashes, challenges reutilizados, rate limit
  └─ OMNIROUTE_URL → OmniRoute, puerto 20128
       (mismo host/red Docker en VPS; servicio externo en Replit)
```

**Termux es solo laboratorio.** En producción el proceso debe estar siempre
encendido, con IP/dominio estable y estado persistente. Android mata procesos,
cambia la IP y no garantiza supervivencia del proceso.

## 2. Qué cambia respecto al Plan B actual en Termux

| Área | Termux (laboratorio) | Producción |
|---|---|---|
| Proceso | `node server.js` manual / PM2 | Docker + `restart: unless-stopped` (VPS) o Replit Deployments |
| Spent hashes | `Map` en memoria — se pierden al reiniciar y resucitan tokens gastados | Redis, `SET NX EX`, atómico y persistente (ver §5) |
| Secreto HMAC | `L402_SECRET` en `.env` local | Mismo secreto, persistido; nunca regenerarlo al arrancar o mueren los tokens viejos |
| Wallet | NWC de Alby Hub / Zeus | Igual, **receive-only** (`make_invoice` + `lookup_invoice`, sin permiso de gasto) |
| Exposición | `localhost:8402` | Cloudflare Tunnel + HTTPS, sin abrir puertos en el firewall |
| OmniRoute | `http://localhost:20128` | Misma red Docker en VPS, o URL interna/externa configurable en Replit |

Decisiones ya fijadas y que no se reabren en el despliegue:

- Precio: **50 sats por petición**.
- Token HMAC, TTL **300 s**, ligado a `payment_hash` + ruta + monto. Es válido
  bajo la actualización token-agnostic de L402 / bLIP-0026, siempre que el
  payload comprometa el `payment_hash` (ver guía L402 vs x402, §1.1).
- Verificación en el primer uso: `sha256(preimage) == payment_hash`
  **Y** `lookupInvoice({ payment_hash })` liquidado. El hash solo no basta:
  quien emite la factura conoce el preimage antes del pago.
- Disciplina de códigos: 402 solo como desafío inicial (sin credencial);
  401 si se presentó una credencial inválida, expirada o ya gastada; 400
  antes de gastar el token; 429 al limitar creación de facturas; 500 sin
  exponer el token en los logs.
- Reutilizar un mismo challenge unos minutos por ruta para no dejar que un
  barrido de peticiones sin pagar cree una factura nueva cada vez.

### Macaroons vs token HMAC (fuente: docs oficiales de L402, 2026-12-01)

L402 es compatible con cualquier token portador que comprometa el
`payment_hash`; el formato **recomendado es Macaroon, no obligatorio**.
Un Macaroon se verifica solo con la llave raíz y criptografía básica,
sin consultar una base de pagos, y el portador puede **atenuarlo y
delegarlo**: por ejemplo, un agente que pagó por almacenamiento puede
pasar el token a un sub-agente restringido a solo lectura o a ciertos
directorios, sin volver al emisor. Aperture, el proxy de referencia en
Go usado por Loop, es la implementación de ese modelo.

El token HMAC del Plan B es válido bajo la actualización token-agnostic
de 2026, pero **no hereda atenuación ni delegación**: cualquier
restricción (ruta, monto, expiración, usos máximos, sub-agente) hay que
codificarla a mano en el payload HMAC y hacerla cumplir en el
middleware. Decisión para este despliegue: se mantiene HMAC por
simplicidad, y si en el futuro un agente necesita delegar tokens con
permisos recortados, se evalúa migrar a Macaroons o a Aperture como
sidecar, no se improvisa un formato nuevo.

## 3. Variables de entorno (sin valores reales)

Copiar `.env.example` a `.env` y rellenarlo en el servidor, nunca en el chat
ni en git. Ningún valor real aparece en este plan.

| Variable | Ejemplo de forma (no un valor real) | Obligatoria |
|---|---|---|
| `NWC_URL` | `nostr+walletconnect://<pubkey>?relay=wss://...&secret=<hex>` | Sí — receive-only, Alby Hub o Zeus |
| `L402_SECRET` | 32 bytes aleatorios, p. ej. salida de `openssl rand -hex 32` | Sí |
| `OMNIROUTE_URL` | `http://localhost:20128/v1/chat/completions` (VPS, misma red) o URL interna de OmniRoute | Sí |
| `PORT` | `8402` | Sí |
| `PRICE_SATS` | `50` | Sí |
| `TOKEN_TTL_S` | `300` | Sí |
| `REDIS_URL` | `redis://redis:6379` (Docker Compose) o URL del Redis externo en Replit | Sí |
| `REDIS_PASSWORD` | Contraseña del Redis (solo si el Redis la exige) | Según el Redis |
| `NODE_ENV` | `production` | Sí |
| `LOG_LEVEL` | `info` | No |
| `CHALLENGE_REUSE_S` | `180` (segundos que se reutiliza un challenge por ruta) | No |
| `INVOICE_CAP_PER_MIN` | `30` (facturas nuevas por minuto, global; ajustar) | No |

`.gitignore` mínimo del repo del proxy:

```
.env
node_modules/
*.log
```

### Secretos y Git Credential Storage (fuente: git-scm.com, Credential Storage)

Los secretos de la app (`NWC_URL`, `L402_SECRET`, `REDIS_PASSWORD`)
**nunca van en git**, ni en `.env` versionado, ni en el archivo de
credenciales de Git. Viven solo en el `.env` del servidor o en los
Secrets de Replit.

Lo que sí resuelve Git Credential Storage es la autenticación con el
remoto Git por HTTPS, para no teclear usuario y contraseña en cada
`git clone` / `push`:

- `cache`: guarda en memoria, nada en disco, se purga a los 15 minutos
  por defecto (`git config --global credential.helper cache`, con
  `--timeout <segundos>` para cambiarlo).
- `store`: guarda en un archivo de texto plano (`~/.git-credentials`
  por defecto, o `--file <ruta>`), sin caducidad. **No usarlo para
  secretos sensibles**: queda en claro en el disco.
- `osxkeychain` (macOS) y **Git Credential Manager** (Windows, también
  sirve a WSL): guardan en el almacén seguro del sistema, cifrado.
  Son la opción recomendada en escritorio.
- Se pueden encadenar varios helpers; Git los consulta en orden.

En el VPS, preferir autenticación SSH con llave sin passphrase para
`git clone`, o un token de acceso personal guardado con `cache` /
credential manager, nunca pegado en la URL del remoto ni en un archivo
versionado. Si un secreto de la app llega a quedar en git por error,
rotarlo de inmediato: cambiar `L402_SECRET` invalida los tokens viejos,
y revocar la conexión NWC en Alby Hub / Zeus y generar una nueva.

## 4. Archivos de este plan

En esta misma carpeta (`files/`):

- `Dockerfile` — imagen Node 22 Alpine, usuario no root, `npm ci`.
- `docker-compose.yml` — servicios `proxy` + `redis`. OmniRoute **no** va
  incluido por defecto: ver §7, hay que decidir dónde corre.
- `.env.example` — plantilla sin valores reales.
- `server.js` — **nuevo 2026-12-01**: proxy de producción completo (ya no
  solo el Plan B de Termux). HMAC single-use TTL 300 s, factura con
  expiry 300 s, `lookupInvoice` con `state === "settled"`, `spendOnce`
  en Redis, challenge reutilizado 180 s, rate limit de facturas 429,
  `/.well-known/l402.json`, `/health` + `/health/live` + `/health/ready`,
  fail closed (503 si Redis/NWC falla), logs sin tokens/preimages.
  Probado 2026-12-01 en scratch: dependencias instaladas
  (@getalby/sdk 5.1.2, bolt11 1.4.2, express 4.22.3, redis 4.7.1,
  fijadas en `package.json`); `/health` 200, `/.well-known/l402.json`
  200, GET a ruta POST 404, credencial inválida 401, sin Redis 503.
  **No probado aún el 402 → pago → 200 real**: requiere NWC_URL real,
  Redis y OmniRoute.
- `package.json` — **nuevo 2026-12-01**: dependencias fijadas a las
  versiones probadas. Nota: `@getalby/sdk` 5.x expone `NWCClient` bajo
  el namespace `nwc` (`new nwc.NWCClient(...)`), no como export directo.
- `cliente-ejemplo.js` — **nuevo 2026-12-01**: cliente Node que hace
  POST → 402, muestra la factura, pide el preimage por stdin y
  reintenta; incluye prueba de replay (esperado 401).
- `Dockerfile` — ahora copia también `redis-store.js` y
  `cliente-ejemplo.js`.
- `docker-compose.yml` — servicio `cloudflared` opcional (comentado,
  requiere `TUNNEL_TOKEN` real).

## 5. Cómo Redis reemplaza el Map en memoria

El `Map` en memoria falla en producción por dos razones: se vacía en cada
reinicio (un token gastado vuelve a valer) y no se comparte entre réplicas.
Redis lo sustituye con operaciones atómicas y TTL.

### Claves

| Clave | Valor | TTL |
|---|---|---|
| `spent:<payment_hash>` | `1` (o JSON con ruta/monto/fecha) | 86400 s (1 día; el token ya caducó a los 300 s, pero el marcador debe sobrevivir al reinicio para que un replay tardío siga siendo 401) |
| `challenge:<ruta>` | JSON `{ header, body }` del 402 | 180 s (`CHALLENGE_REUSE_S`) |
| `rl:invoice:<ip>` | contador de facturas nuevas | 60 s |
| `rl:req:<token_id_o_ip>` | contador de peticiones | 60 s |

### Reglas

1. **Marcar gastado es atómico:** `SET spent:<ph> 1 NX EX 86400`. Si
   devuelve nulo, el hash ya estaba gastado → 401 `token_already_spent`.
   No debe haber un `await` entre comprobar y marcar.
2. **Orden correcto en el middleware:** validar HMAC → comprobar
   `sha256(preimage)` → `lookupInvoice` liquidado → `spendOnce` atómico →
   solo entonces reenviar a OmniRoute. Si OmniRoute devuelve 502 sin haber
   hecho trabajo, el caso es ambiguo: documentar si se permite reintentar
   con el mismo token en una ventana corta de idempotencia o si se pierde;
   no inventar un reembolso, L402 no define flujo de reembolso.
3. **Challenge reutilizado:** antes de llamar a `makeInvoice`, leer
   `challenge:<ruta>`; si existe, devolver ese mismo 402. Solo crear una
   factura nueva cuando no hay challenge vigente.
4. **Rate limit antes de crear facturas:** `INCR rl:invoice:<ip>` con
   `EXPIRE` en el primer incremento; si supera el tope → 429 con
   `Retry-After`. El límite por IP no basta detrás de un túnel/proxy (todos
   pueden llegar como `127.0.0.1`): usar `X-Forwarded-For` o la identidad
   del token cuando exista.
5. **Persistencia:** en Docker Compose el volumen `redis-data` persiste
   entre reinicios del contenedor. En Replit no hay Docker local: usar un
   Redis externo (ver §6).

El código de referencia está en `redis-store.js`.

## 6. Opción A — Replit (la más rápida para probar en público)

Replit ya está conectado. Es el camino más corto para tener una URL pública,
pero con dos límites que hay que aceptar: el filesystem es efímero y no hay
Docker Compose local, así que **Redis debe ser externo** y OmniRoute debe
estar accesible desde Replit (no `localhost:20128` del teléfono).

Pasos:

1. Crear/importar el Repl con el repo del proxy (`server.js`,
   `package.json`, `Dockerfile` es opcional aquí; Replit usa su propio
   entorno Node).
2. En **Secrets** (no en el código) poner: `NWC_URL`, `L402_SECRET`,
   `OMNIROUTE_URL`, `REDIS_URL` (externo), `PORT=8402`, `PRICE_SATS=50`,
   `TOKEN_TTL_S=300`, `NODE_ENV=production`.
3. Instalar dependencias del proxy y añadir el cliente Redis
   (`npm install redis` si `redis-store.js` se integra; verificar la
   versión que se fije en `package.json` al instalar).
4. Adaptar `server.js`: importar el store de Redis en lugar del `Map`, y
   leer `OMNIROUTE_URL` y `REDIS_URL` de entorno.
5. Probar en el Repl con la checklist del §8 contra la URL del Repl.
6. Publicar con **Replit Deployments** (Autoscale o Reserved VM, según
   tráfico esperado) para que no se duerma. El plan gratuito / on-demand
   que duerme el Repl no es producción.
7. Opcional: poner Cloudflare Tunnel / dominio propio delante, en lugar de
   exponer directamente el dominio `*.replit.dev`.

Pendiente de César para esta opción: cuenta/proyecto de Replit donde vivirá
el proxy, URL pública de OmniRoute accesible desde Replit, y proveedor de
Redis externo elegido (sin cuenta creada en este plan).

## 7. Opción B — VPS con Docker + Cloudflare Tunnel (recomendada para producción)

Es la opción recomendada: control total, estado persistente y sin depender
del teléfono ni del ciclo de sueño de Replit.

### 7.1 Dónde corre OmniRoute (decidir antes de desplegar)

El proxy solo reenvía a `OMNIROUTE_URL`. Hay tres posibilidades; el plan
no inventa cuál es la de César. En cualquiera de ellas aplica el §0:
versión 3.8.52 o posterior (última conocida 3.8.54), login activado con
contraseña de gestión antes del primer arranque, `STORAGE_ENCRYPTION_KEY`
y loopback-only:

1. **OmniRoute en el mismo VPS** (recomendado): se añade como servicio en
   `docker-compose.yml` (ver la plantilla comentada al final del archivo)
   o se corre como proceso del host, y `OMNIROUTE_URL` apunta a la red
   interna (`http://omniroute:20128/...` o `http://localhost:20128/...`).
2. **OmniRoute en otro servidor accesible por HTTPS:** poner su URL pública
   o privada en `OMNIROUTE_URL`.
3. **OmniRoute sigue en Termux:** no es producción; el VPS dependería del
   teléfono encendido y alcanzable. No recomendado.

### 7.2 Pasos en el VPS

```bash
# 1. En el VPS (Ubuntu/Debian), instalar Docker y Compose
sudo apt update && sudo apt install -y docker.io docker-compose-plugin
sudo usermod -aG docker $USER   # volver a entrar en sesión

# 2. Traer el código del proxy
git clone <URL_DEL_REPO_DEL_PROXY> ~/l402-proxy
cd ~/l402-proxy

# 3. Variables (sin valores reales en este plan)
cp files/.env.example .env   # o copiarlo desde el repo, según dónde viva
nano .env                    # rellenar NWC_URL, L402_SECRET, OMNIROUTE_URL, REDIS_URL

# 4. Levantar proxy + Redis
docker compose up -d --build
docker compose ps
docker compose logs -f proxy

# 5. Salud local
curl -s http://localhost:8402/health; echo
curl -s http://localhost:8402/ ; echo
```

### 7.3 Cloudflare Tunnel (sin abrir puertos)

Cloudflare ya está conectado. El túnel evita exponer el puerto 8402 y da
HTTPS con dominio propio.

```bash
# Instalar cloudflared en el VPS (según la guía oficial de Cloudflare
# para la distribución del VPS) y crear el túnel
cloudflared tunnel create l402-proxy
cloudflared tunnel route dns l402-proxy <DOMINIO_O_SUBDOMINIO>
```

Configuración del túnel (`~/.cloudflared/config.yml`, valores de ejemplo
de forma, no reales):

```yaml
tunnel: <TUNNEL_ID>
credentials-file: /home/<usuario>/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: <DOMINIO_O_SUBDOMINIO>
    service: http://localhost:8402
  - service: http_status:404
```

Levantar el túnel como servicio (systemd) para que sobreviva a reinicios,
o con `docker compose` si se prefiere el contenedor de `cloudflared`.
Verificar: `curl https://<DOMINIO_O_SUBDOMINIO>/health`.

Pendiente de César para esta opción: VPS elegido (proveedor/cuenta), dominio
o subdominio, y dónde corre OmniRoute (§7.1).

## 8. Checklist de verificación 402 → pago → 200 (producción)

Adaptar la checklist del test kit (`prueba-402-pago-200.md`) a la URL
pública. `BASE` es el dominio público (o la URL del Repl en la opción A).

```bash
BASE=https://<DOMINIO_O_SUBDOMINIO>   # sin valores reales en este plan

# 0. Salud
curl -s $BASE/health; echo

# 1. Sin pago → 402 con factura de 50 sats
curl -i -X POST $BASE/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}'
# Esperado: 402, WWW-Authenticate: L402, invoice bolt11, payment_hash.
# Guardar la respuesta en /tmp/resp402.json como en el test kit.

# 2. Pagar la factura (50 sats) desde la wallet y anotar el preimage.

# 3. Reintento con EXACTAMENTE el token/formato del 402 → 200
curl -i -X POST $BASE/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: L402 <TOKEN_DEL_402>:<PREIMAGE>" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}'
# Esperado: 200 con la respuesta de OmniRoute.

# 4. Replay: repetir el paso 3 con el mismo token → 401 token_already_spent
# 5. Token inválido / expirado → 401 (nunca 402 de nuevo tras presentar credencial)
# 6. GET a la ruta POST → 404 (la ruta solo es POST)
# 7. Reiniciar el proxy (docker compose restart proxy) y repetir el paso 4:
#    el token gastado debe seguir siendo 401 (Redis persistió el marcador)
# 8. Barrido sin pagar: varias peticiones sin credencial deben reutilizar
#    el mismo challenge unos minutos y no crear una factura nueva cada vez;
#    al superar el tope, 429 con Retry-After
```

## 9. Qué queda pendiente de César (actualizado 2026-12-09)

- [x] **Seguridad primero (§0):** OmniRoute 3.8.55 confirmada, por encima de ≤3.8.50. En Termux `/v1/models` da 401, no 500. En VPS, antes del primer arranque: login con contraseña de gestión y `STORAGE_ENCRYPTION_KEY`.
- [x] Confirmar el flujo 402 → pago → 200 con la `NWC_URL` real: **confirmado 2026-12-09**, en local y en público por trycloudflare.com, con pago externo (gpt-6-luna, 25 tokens, 200), registrado en Sheets.
- [x] Decidir: **token de un solo uso** (50 sats = 1 petición, con `spendOnce` en Redis). Implementado en `server.js`.
- [x] Elegir la vía de producción: **VPS + Cloudflare Tunnel (opción B, recomendada)**.
- [ ] Dominio o subdominio público para el proxy.
- [ ] Dónde corre OmniRoute en producción (§7.1): plantilla en `docker-compose.yml` con `cheaperinference/omniroute:3.8.55`, digest a tomar al desplegar.
- [ ] Cuenta del VPS, y proveedor de Redis externo si se elige Replit (no aplica en VPS, Redis va en Compose).
- [ ] Generar `L402_SECRET` (32 bytes) y la conexión NWC receive-only en Alby Hub o Zeus; no compartir ni pegar ninguno en el chat. Nota: en Termux ya hay un `.env` funcionando con estos valores; en el VPS hay que copiarlos por `scp`, no por chat.
- [ ] (Futuro, solo si lo pide un comprador) segunda vía x402 con `@x402/express` v2 + facilitador CDP; no forma parte de este despliegue.

## 10. Fuentes usadas para este plan

- Guía `l402-vs-x402` (artefacto) y reporte de investigación
  `workspace/research_notes/l402-x402-middleware-protocol-20261201-0231/report.md`
  (2026-11-30): L402 primario, token HMAC token-agnostic, spent store
  durable, x402 como segunda vía.
- Test kit `prueba-402-pago-200.md` (2026-11-28): pasos 402 → pago → 200
  y tabla de diagnóstico (404 / 500 `Payment gateway error` / 402 repetido /
  200 sin pagar).
- RFC 7231 §6.5.2: el 402 está reservado para uso futuro; HTTP no define
  el mecanismo de pago, por eso L402/x402 definen sus propios headers.
- Docs de Lightning Terminal (`run-litd`): `litd` es para correr un nodo
  LND propio, no es el middleware L402; no se usa en este plan.
