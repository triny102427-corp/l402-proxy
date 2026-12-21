# Hub propio (Alby Hub autocustodiado) — plan

## Qué es y qué no es

- **Hub propio = tu propio nodo Lightning**, con Alby Hub como interfaz.
  Tú guardas las llaves y el mnemonic. Nadie más puede congelarlo.
- **No es tu cuenta actual.** Hoy cobras en Alby Hub en la nube
  (`getalby.com`), con `NWC_URL` de esa cuenta. Un hub propio es una
  wallet **nueva y vacía**, con otra `NWC_URL`. Migrar el proxy significa
  cambiar `NWC_URL` en `.env` y fondear el hub nuevo.
- **No va en Termux.** Alby Hub necesita 2 GB RAM + 1 GB disco con
  backend LDK, servicio siempre encendido y systemd. Tu teléfono está
  en 78% RAM, sin systemd, y se duerme. Va en el mismo VPS del proxy
  o en otro servidor siempre encendido.

## Dónde

VPS Ubuntu/Debian, x86_64 o aarch64, 2 GB RAM mínimo, 1 GB disco libre.
Mismo VPS que el proxy L402 si cabe en RAM, o VPS aparte solo para el hub.

## Instalación (VPS, no Termux)

La vía recomendada por getAlby es el script de instalación con systemd,
que instala el hub como servicio que arranca al boot y se reinicia si falla.

```bash
# x86_64:
curl -s https://raw.githubusercontent.com/getAlby/hub/master/scripts/linux-x86_64/install.sh | bash -s -- -y -s
# aarch64 (ARM64):
curl -s https://raw.githubusercontent.com/getAlby/hub/master/scripts/linux-aarch64/install.sh | bash -s -- -y -s
systemctl status albyhub
```

O manual con el binario de la release:
`albyhub-Server-Linux-aarch64.tar.bz2` (ARM64) o
`albyhub-Server-Linux-x86_64.tar.bz2` (x86_64), desde
`https://github.com/getAlby/hub/releases/latest`.

Tras instalar, abre el setup en el navegador:
`http://<IP-VPS>:8029?c=<SETUP_CODE>` — el código lo imprime el instalador.
Ahí se crea la contraseña del hub y se genera el mnemonic.

## Configuración inicial

1. Guardar el **mnemonic en papel / gestor de contraseñas**, nunca en
   chat, git ni notas del teléfono. Sin mnemonic no hay recuperación.
2. Contraseña del hub larga, distinta a la de gestión de OmniRoute.
3. Backend por defecto: **LDK** (nodo embebido). No cambiarlo después
   sin re-inicializar el hub. Alternativas: LND, Phoenixd, Cashu, CLN.
4. **No exponer el hub directo a internet.** Alby Hub está pensado para
   red privada o VPN. Solo el proxy L402 sale por Cloudflare Tunnel.
   El panel del hub va por túnel privado o SSH, nunca público.
5. Fondear el hub: enviar sats por Lightning desde tu Alby Cloud o
   desde MEXC por retiro Lightning, y abrir canal con un LSP si hace falta
   liquidez entrante para recibir pagos.

## Conectar el proxy al hub propio

En el panel del hub: crear una conexión NWC **receive-only** para el proxy,
con presupuesto y permisos solo `make_invoice` + `lookup_invoice`.
Copiar esa `NWC_URL` nueva al `.env` del VPS por `scp`, nunca por chat,
y reiniciar el proxy:

```bash
docker compose up -d --build
curl -s http://localhost:8402/health/ready
```

Probar 402 → pago → 200 con la `NWC_URL` nueva antes de apagar la vieja.
La vieja (Alby Cloud) queda como respaldo hasta que la nueva esté probada.

## Skills y tools

- **Skill:** `npx skills add getAlby/hub-skill --skill alby-hub`
  (o `git clone --depth 1 https://github.com/getAlby/hub-skill`).
  Gestiona el hub por CLI, no es la wallet en sí.
- **CLI:** `npx -y @getalby/hub-cli [options] <command>`
  Conecta por defecto a `http://localhost:8029`, o `-u <url>` /
  `HUB_URL`. `setup` solo se corre una vez, al crear el hub.
- **Python:** `pip install nostrwalletconnect` — cliente NWC en Python
  (ver `cliente-python.py` en este repo). No hay SDK oficial de Alby
  Hub en Python; `pyalby` (PyPI, 2024) es experimental y usa la API
  custodial de getalby.com, no la del hub propio. Para el hub propio,
  NWC es la vía correcta.
- **Node (actual):** `@getalby/sdk` 5.1.2 + `@getalby/cli` para pagar.

## Checklist antes de migrar

- [ ] VPS con 2 GB RAM libre para el hub, aparte del proxy + Redis + OmniRoute.
- [ ] Mnemonic guardado fuera del teléfono.
- [ ] Hub fondeado y con canal / liquidez entrante probada con un pago de 50 sats.
- [ ] NWC receive-only nueva probada en el proxy, 402 → pago → 200 + replay 401.
- [ ] Respaldo del hub hecho (mnemonic + backup en el panel).
- [ ] Alby Cloud vieja sin apagar hasta confirmar la nueva.
