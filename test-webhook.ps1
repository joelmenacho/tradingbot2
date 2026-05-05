Invoke-RestMethod `
  -Uri "http://localhost:3000/webhook/signal" `
  -Method POST `
  -Headers @{ "x-api-key" = "mi_token_secreto_super_seguro" } `
  -ContentType "application/json" `
  -Body '{"action":"buy","symbol":"BTCUSDT","price":65000,"risk_percentage":1,"source":"powershell-test"}'
