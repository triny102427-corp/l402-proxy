# Despliegue L402 en Fly.io

Preparado el 2026-12-19. Actualizado 2026-12-20: Redis y OmniRoute desplegados privados en Fly `iad` con volúmenes de 1 GB; Alby Hub v1.24.10 desplegado (`alby-hub-cesar`, wallet nueva vacía); `server.js` vigente sincronizado (15,610 bytes, `3391bce7`, SDK 5.1.2). Proxy aún sin desplegar: sería la 4ª Machine y el plan Free permite 3; faltan tarjeta/crédito, setup del Hub, inbound y conexiones NWC distintas. Ver `workspace/proactivity/fly-manana-20dic.md`.

## Arquitectura

Tres apps en la misma organización Fly, región `iad`:

1. `l402-proxy-cesar`: única pública, HTTPS en `https://l402-proxy-cesar.fly.dev`, puerto interno 8402, 512 MB.
2. `omniroute-cesar`: privada, sin `http_service`, imagen `cheaperinference/omniroute:3.8.55`, 1 GB, volumen `omniroute_data`.
3. `l402-redis-cesar`: privada, sin `http_service`, Redis 7 Alpine con AOF, 256 MB, volumen `redis_data`.

El proxy llama a OmniRoute por `http://omniroute-cesar.internal:20128/api/v1/chat/completions` y a Redis por `redis://l402-redis-cesar.internal:6379`.

Costo estimado de referencia en `iad`, siempre encendido: proxy 512 MB US$3.69/mes + OmniRoute 1 GB US$6.70/mes + Redis 256 MB US$2.19/mes + volúmenes. Total aproximado US$13/mes antes de egress. Verificar en la calculadora de Fly antes de desplegar.

## Antes de desplegar

- El `server.js` que suba debe ser el verificado en Termux: 15,610 bytes, sha256 prefijo `3391bce7`, `tagsObject` 2. La copia local de este workspace es la anterior de 14,681 bytes / `4112b0a8`; no desplegar esa sin sincronizar primero la vigente.
- `@getalby/sdk` fijada en 5.1.2. No subir a 9.x sin probar imports.
- Crear primero en Alby `l402-proxy-ro` receive-only y `pagador-pruebas` de 1,000 sats. Fly no arregla la conexión muerta ni el inbound.
- Fijar OmniRoute por digest al desplegar: tomar el digest de `cheaperinference/omniroute:3.8.55` y usar `3.8.55@sha256:<digest>`. Nunca `latest`.
- Verificar en la imagen de OmniRoute el directorio de datos y las variables de login antes del primer arranque: `requireLogin` con contraseña de management, nunca `CHANGEME`, y `STORAGE_ENCRYPTION_KEY`. El montaje `/data` de `fly-omniroute.toml` debe confirmarse contra la imagen; si la imagen usa otra ruta, corregir el destino antes de crear el volumen.
- OmniRoute no lleva `http_service`: no debe tener IP pública. Confirmar con `fly ips list -a omniroute-cesar` y lo mismo para Redis.

## Comandos

Instalar flyctl y entrar:

```bash
curl -L https://fly.io/install.sh | sh
fly auth login
```

Crear apps y volúmenes:

```bash
fly apps create l402-proxy-cesar
fly apps create omniroute-cesar
fly apps create l402-redis-cesar
fly volumes create redis_data --app l402-redis-cesar --region iad --size 1
fly volumes create omniroute_data --app omniroute-cesar --region iad --size 1
```

Secretos del proxy, pegados solo en la terminal, nunca en chat ni en `fly.toml`:

```bash
read -rsp "NWC_URL receive-only: " NWC_URL; echo
fly secrets set NWC_URL="$NWC_URL" --app l402-proxy-cesar
unset NWC_URL
fly secrets set L402_SECRET="$(openssl rand -hex 32)" --app l402-proxy-cesar
fly secrets list --app l402-proxy-cesar
```

Secretos de OmniRoute según su configuración verificada, con el mismo patrón `read -rsp`. No reutilizar el `L402_SECRET` de Termux si se quiere rotar al migrar; si se reutiliza, los tokens viejos siguen válidos hasta expirar.

Desplegar en orden, Redis y OmniRoute primero:

```bash
fly deploy --config fly-redis.toml --app l402-redis-cesar
fly deploy --config fly-omniroute.toml --app omniroute-cesar
fly deploy --config fly.toml --app l402-proxy-cesar
```

## Verificación

```bash
curl -s https://l402-proxy-cesar.fly.dev/health; echo
curl -s https://l402-proxy-cesar.fly.dev/health/ready; echo
curl -s https://l402-proxy-cesar.fly.dev/.well-known/l402.json; echo
fly logs --app l402-proxy-cesar
fly ips list --app omniroute-cesar
fly ips list --app l402-redis-cesar
```

Meta: health ok a 50 sats, ready redis ok, OmniRoute y Redis sin IP pública, y POST sin pagar devolviendo 402 con factura. Recién entonces prueba pagada con `pagador-pruebas`, replay 401 y registro en el ledger.

## Pendiente

- Método de pago de César en Fly (cuenta ya creada; 4ª Machine y siempre-encendido).
- Setup del Alby Hub en Fly, cotización inbound y conexiones Alby nuevas para 50 sats.
- Digest de OmniRoute y ruta de datos de su imagen verificados.
