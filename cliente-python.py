#!/usr/bin/env python3
"""
Cliente L402 en Python — paga 50 sats y reintenta.

Uso:
    pip install nostrwalletconnect requests
    export NWC_URL='nostr+walletconnect://...'   # pagador, con presupuesto
    export L402_BASE='http://localhost:8402'     # o la URL publica del proxy
    python3 cliente-python.py "ping"

Flujo: POST sin pagar -> 402 con invoice y token -> pay_invoice
-> reintentar con Authorization: L402 <token>:<preimage> -> 200
-> repetir el mismo token -> 401 token_already_spent

Nunca pegar NWC_URL en el chat ni en git. Solo en variables de entorno.
"""
import asyncio
import json
import os
import sys

import requests
from nostrwalletconnect import NWCClient

BASE = os.environ.get("L402_BASE", "http://localhost:8402").rstrip("/")
NWC_URL = os.environ.get("NWC_URL", "")
MODEL = os.environ.get("L402_MODEL", "gpt-6-luna")


async def pay_invoice(invoice: str) -> str:
    async with NWCClient(NWC_URL) as nwc:
        result = await nwc.pay_invoice(invoice)
        return result.preimage


def post(prompt: str, auth: str | None = None) -> requests.Response:
    headers = {"Content-Type": "application/json"}
    if auth:
        headers["Authorization"] = auth
    return requests.post(
        f"{BASE}/v1/chat/completions",
        headers=headers,
        json={"model": MODEL, "messages": [{"role": "user", "content": prompt}]},
        timeout=15,
    )


def main() -> int:
    if not NWC_URL or "nostr+walletconnect://" not in NWC_URL:
        print("FATAL: NWC_URL no configurado en el entorno", file=sys.stderr)
        return 1
    prompt = sys.argv[1] if len(sys.argv) > 1 else "ping"

    r1 = post(prompt)
    print("sin pagar:", r1.status_code)
    if r1.status_code != 402:
        print(r1.text[:500])
        return 1
    challenge = r1.json()
    invoice = challenge["invoice"]
    token = challenge["token"]
    print("invoice primeros 12:", invoice[:12])
    print("token primeros 12:", token[:12])
    print("payment_hash primeros 12:", str(challenge.get("payment_hash", ""))[:12])

    preimage = asyncio.run(pay_invoice(invoice))
    print("preimage primeros 8:", preimage[:8])

    r2 = post(prompt, auth=f"L402 {token}:{preimage}")
    print("con pago:", r2.status_code)
    print(json.dumps(r2.json(), indent=2)[:800])
    if r2.status_code != 200:
        return 1

    r3 = post(prompt, auth=f"L402 {token}:{preimage}")
    print("replay (esperado 401):", r3.status_code, r3.text[:200])
    return 0 if r3.status_code == 401 else 1


if __name__ == "__main__":
    raise SystemExit(main())
