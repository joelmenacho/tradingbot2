#!/usr/bin/env bash
curl -X POST "http://localhost:3000/webhook/signal" \
  -H "Content-Type: application/json" \
  -H "x-api-key: mi_token_secreto_super_seguro" \
  -d '{"action":"buy","symbol":"BTCUSDT","price":65000,"risk_percentage":1,"source":"curl-test"}'
