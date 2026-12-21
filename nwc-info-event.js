// Lee el info event NIP-47 (kind 13194) de la wallet desde el relay.
// No imprime el secret ni la NWC_URL completa: solo relay, metodos y cifrado.
import "dotenv/config";

const raw = process.env.NWC_URL || "";
let url;
try {
  url = new URL(raw);
} catch {
  console.log("NWC_URL: no parseable");
  process.exit(1);
}

const walletPubkey = url.hostname || url.pathname.replace(/^\/\//, "");
const relay = url.searchParams.get("relay");
console.log("relay:", relay || "(sin relay)");
console.log("wallet_pubkey_len:", walletPubkey.length);

if (!relay || walletPubkey.length !== 64) {
  console.log("info_event: no se puede consultar, faltan relay o pubkey de 64");
  process.exit(1);
}

const ws = new WebSocket(relay);
const subId = "nwc-info";
const timer = setTimeout(() => {
  console.log("info_event: sin respuesta del relay en 15s");
  try { ws.close(); } catch {}
  process.exit(2);
}, 15000);

ws.addEventListener("open", () => {
  ws.send(JSON.stringify(["REQ", subId, { kinds: [13194], authors: [walletPubkey], limit: 1 }]));
});

ws.addEventListener("message", (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  if (msg[0] === "EVENT" && msg[1] === subId) {
    const event = msg[2] || {};
    const tags = Array.isArray(event.tags) ? event.tags : [];
    const encryption = tags.find((t) => t[0] === "encryption");
    console.log("info_event: encontrado");
    console.log("metodos:", String(event.content || "").slice(0, 200));
    console.log("encryption:", encryption ? encryption[1] : "(sin tag: se asume nip04)");
    clearTimeout(timer);
    try { ws.send(JSON.stringify(["CLOSE", subId])); ws.close(); } catch {}
    process.exit(0);
  }
  if (msg[0] === "EOSE" && msg[1] === subId) {
    console.log("info_event: el relay no tiene kind 13194 para esta wallet");
    console.log("lectura: wallet service no publicado o conexion muerta del lado de Alby");
    clearTimeout(timer);
    try { ws.close(); } catch {}
    process.exit(3);
  }
  if (msg[0] === "NOTICE") {
    console.log("relay_notice:", String(msg[1] || "").slice(0, 200));
  }
});

ws.addEventListener("error", () => {
  console.log("relay: error de conexion websocket");
  clearTimeout(timer);
  process.exit(4);
});
