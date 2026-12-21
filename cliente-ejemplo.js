// cliente-ejemplo.js — Cómo paga un agente el proxy L402 (sin API key).
// Uso:
//   PROXY_URL=https://<TU-DOMINIO> node cliente-ejemplo.js
// El script hace el POST sin pagar, recibe el 402, muestra la factura
// bolt11 de 50 sats, espera a que pegues el preimage tras pagarla en
// tu wallet, y reintenta con Authorization: L402 <token>:<preimage>.
//
// No automatiza el pago: el preimage lo obtiene quien paga la factura
// en su wallet Lightning. Nunca pegues aquí NWC_URL ni secretos.

const PROXY_URL = process.env.PROXY_URL || "http://localhost:8402";
const BODY = {
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "hola" }],
};

async function post(auth) {
  const headers = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = auth;
  return fetch(`${PROXY_URL}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(BODY),
  });
}

// 0. Descubrimiento gratuito (sin pago)
const discovery = await fetch(`${PROXY_URL}/.well-known/l402.json`).then((r) => r.json());
console.log("Precio:", discovery.price_sats, "sats por petición");

// 1. Sin pagar -> 402
const first = await post();
if (first.status !== 402) {
  console.log("Esperaba 402, llegó:", first.status, await first.text());
  process.exit(1);
}
const challenge = await first.json();
console.log("Factura (pagar 50 sats):", challenge.invoice);
console.log("Token:", challenge.token);

// 2. Pagar en tu wallet y pegar el preimage
const { createInterface } = await import("node:readline");
const rl = createInterface({ input: process.stdin, output: process.stdout });
const preimage = await new Promise((resolve) =>
  rl.question("Preimage tras pagar: ", (v) => resolve(v.trim()))
);
rl.close();

// 3. Reintento con pago -> 200
const second = await post(`L402 ${challenge.token}:${preimage}`);
console.log("Segundo intento:", second.status);
console.log(await second.text());

// 4. Replay con el mismo token -> debe ser 401 token_already_spent
const replay = await post(`L402 ${challenge.token}:${preimage}`);
console.log("Replay (esperado 401):", replay.status, await replay.text());
