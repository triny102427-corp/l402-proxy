// stub-omniroute.js — Upstream falso para probar el proxy L402 sin OmniRoute
// Uso: probar SOLO la capa de pago (402 -> pago 50 sats -> 200) mientras
// OmniRoute en Termux sigue en 500 por el error fatal de sharp.
// NO es un modelo real: devuelve siempre la misma respuesta 200.
//
// Por qué funciona: server.js reenvía a OMNIROUTE_URL (env, por defecto
// http://localhost:20128/v1/chat/completions) y devuelve el status/texto
// del upstream tal cual. Cambiando OMNIROUTE_URL al stub, el 200 final
// prueba HMAC + lookupInvoice + spendOnce en Redis, sin depender de sharp.
//
// Uso en Termux (dos sesiones):
//   Sesión 1 (stub):
//     cd ~/l402-proxy
//     node stub-omniroute.js
//     # debe imprimir: stub-omniroute listening on 20199
//   Sesión 2 (proxy, con Redis corriendo y .env real):
//     cd ~/l402-proxy
//     OMNIROUTE_URL=http://localhost:20199/v1/chat/completions node server.js
//   Sesión 3 (prueba, igual que prueba-402-pago-200.md pero contra el stub):
//     curl -s -X POST http://localhost:8402/v1/chat/completions \
//       -H "Content-Type: application/json" \
//       -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}'
//     # Esperado: 402 con factura de 50 sats. Pagar, anotar preimage,
//     # reintentar con Authorization: L402 <token>:<preimage>
//     # Esperado: 200 con {"id":"stub-omniroute",...} (NO una respuesta real del modelo)
//
// Interpretación:
//   - 402 -> pago -> 200 del stub: la capa de pago funciona. Lo que falta
//     es solo OmniRoute/sharp (rebuild en rebuild-sharp-termux.md, o VPS).
//   - 402 -> pago -> 401/500/502: el fallo está en la capa de pago
//     (preimage, lookupInvoice, Redis), no en OmniRoute. Ver tabla de
//     diagnóstico en prueba-402-pago-200.md.
//   - Replay con el mismo token -> 401 token_already_spent (Redis).
//
// Al terminar: matar el stub (Ctrl+C), quitar OMNIROUTE_URL del arranque
// del proxy y volver a probar contra OmniRoute real cuando sharp cargue.
// No subir NWC_URL ni L402_SECRET con este archivo; van solo en .env.

import http from "node:http";

const PORT = Number(process.env.STUB_PORT || 20199);

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    let parsed = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        method: req.method,
        url: req.url,
        model: parsed?.model ?? null,
      })
    );
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        id: "stub-omniroute",
        object: "chat.completion",
        model: parsed?.model ?? "stub",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "STUB: pago validado por el proxy L402, respuesta no generada por OmniRoute.",
            },
            finish_reason: "stop",
          },
        ],
      })
    );
  });
});

server.listen(PORT, () => {
  console.log(`stub-omniroute listening on ${PORT}`);
});
