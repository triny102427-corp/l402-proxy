#!/data/data/com.termux/files/usr/bin/bash
# Revive + chequeo L402 en Termux en un solo pase. Salida corta (<35 lineas), sin secretos.
# Uso: cd ~/l402-proxy && bash revive-l402-termux.sh
cd ~/l402-proxy || { echo "sin ~/l402-proxy"; exit 1; }
mkdir -p ~/tmp
echo "== entorno =="
echo "node: $(node -v 2>/dev/null)  server.js: $(stat -c%s server.js 2>/dev/null) bytes  tagsObject: $(grep -c tagsObject server.js 2>/dev/null)  ioredis: $(grep -c ioredis server.js 2>/dev/null)"
node -e "require('dotenv').config(); const u=new URL(process.env.OMNIROUTE_URL||'http://localhost:20128/v1/chat/completions'); console.log('omniroute_path:', u.pathname); console.log('nwc_len:', (process.env.NWC_URL||'').length, 'secret_len:', (process.env.L402_SECRET||'').length);" 2>/dev/null

health_ok() { curl -s --max-time 5 http://localhost:8402/health 2>/dev/null | grep -q '"status":"ok"'; }

if ! health_ok; then
  echo "== reviviendo (health vacio) =="
  redis-cli ping >/dev/null 2>&1 || { redis-server --ignore-warnings ARM64-COW-BUG --daemonize yes --save '' --appendonly no --bind 127.0.0.1 --port 6379 >/dev/null 2>&1; sleep 2; }
  export OMNIROUTE_SERVER_HOST=127.0.0.1
  pm2 describe omniroute >/dev/null 2>&1 && pm2 restart omniroute --update-env >/dev/null 2>&1 || pm2 start npx --name omniroute -- -y omniroute serve --port 20128 >/dev/null 2>&1
  pm2 describe l402-proxy >/dev/null 2>&1 && pm2 restart l402-proxy --update-env >/dev/null 2>&1 || pm2 start server.js --name l402-proxy >/dev/null 2>&1
  pm2 save >/dev/null 2>&1
  for i in $(seq 1 10); do health_ok && break; sleep 5; done
fi

echo "== salud =="
echo -n "health: "; curl -s --max-time 5 http://localhost:8402/health; echo
echo -n "ready:  "; curl -s --max-time 5 http://localhost:8402/health/ready; echo
echo -n "redis:  "; redis-cli ping 2>&1
echo -n "omniroute: "; curl -s --max-time 5 -o /dev/null -w "%{http_code}\n" http://127.0.0.1:20128/v1/models
pm2 list 2>/dev/null | grep -E "l402-proxy|omniroute" | awk '{print $2, $4, $12}'

if health_ok; then
  echo "== prueba 402 sin pagar =="
  rm -f ~/tmp/resp402.json
  curl -s --max-time 60 -o ~/tmp/resp402.json -w "status: %{http_code}\n" -X POST http://localhost:8402/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"pong"}]}'
  node -e "const r=require(process.env.HOME+'/tmp/resp402.json'); console.log('price_sats:',r.price_sats,'expires_in_s:',r.expires_in_s,'ph_prefix:',(r.payment_hash||'').slice(0,8),'invoice_len:',(r.invoice||'').length,'token_len:',(r.token||'').length,'error:',r.error||'(ninguno)')" 2>/dev/null || echo "sin resp402.json (revisa status)"
else
  echo "== health sigue vacio: ultimos logs =="
  pm2 logs l402-proxy --lines 15 --nostream 2>/dev/null | tail -15
fi
echo "FIN - pega solo esta salida"
