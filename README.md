# Telegram Binance ML Bot con Gestión de Sesiones

Proyecto Node.js + Telegram + Binance + Express Webhook + Python ML.

Incluye implementación de las fases nuevas:

- Fase 1: Gestión básica de sesión.
- Fase 2: Bloqueo de entradas por sesión y riesgo.

## Componentes

```txt
bot/telegram.js                  Bot Telegram y comandos manuales
server.js                        Servidor Express
webhook/signal.controller.js      Endpoint POST /webhook/signal
middleware/security.middleware.js Seguridad x-api-key
services/binance.service.js       Comunicación con Binance Spot/Testnet
session/session.manager.js        Gestión de sesión, capital base y consolidación
session/session.store.js          Persistencia JSON de sesión
session/session.store.json        Estado local de sesión
risk/sessionRisk.service.js       Reglas de riesgo de sesión
ml/ml_signal_engine.py            Motor Python ML
```

## Instalación Node

```bash
npm install
cp .env.example .env
npm run dev
```

En Windows puedes copiar `.env.example` y renombrarlo como `.env`.

## Variables principales

```env
BINANCE_TESTNET=true
TEST_MODE=false
WEBHOOK_API_KEY=mi_token_secreto_super_seguro
PORT=3000
```

Para pruebas reales en Testnet:

```env
BINANCE_TESTNET=true
TEST_MODE=false
```

## Flujo recomendado de prueba

1. Iniciar Node:

```bash
npm run dev
```

2. En Telegram:

```txt
/session start
/session status
```

3. Enviar una señal manual:

```txt
LONG BTCUSDT 80000 1%
```

4. Revisar órdenes y saldo:

```txt
/orders
/balance
```

5. Cerrar sesión manualmente:

```txt
/session close
```

## Reglas implementadas

### Capital base de sesión

Se guarda en `session/session.store.json`.
Por defecto inicia en 1000 USDT.

### Pérdida máxima por sesión

10% del capital base.
Ejemplo: capital base 1000 USDT → pérdida máxima 100 USDT.

### Riesgo por operación

Antes de ejecutar una orden, el sistema estima la exposición según:

```txt
USDT disponible * capitalPercent / 100
```

Si esa exposición supera el 10% del capital base, la orden se bloquea.

### Bloqueo sin sesión

No se permite operar si no existe sesión activa.
Afecta a:

- Telegram manual
- Webhook externo
- Python ML mediante webhook

### Modo protección

Cuando la sesión alcanza +20% del capital base, se marca como `PROFIT_PROTECTION` y se bloquean nuevas entradas.

### Cierre manual y consolidación

`/session close` consolida capital solo si el resultado estimado fue positivo y no hubo intervención automática.
Después del cierre se bloquea una nueva sesión por 30 minutos.

## Comandos Telegram

```txt
/start
/help
/balance
/orders
/orders BTCUSDT
/cancel BTCUSDT
/session start
/session status
/session close
```

## Webhook

Endpoint:

```txt
POST http://localhost:3000/webhook/signal
```

Headers:

```txt
x-api-key: mi_token_secreto_super_seguro
Content-Type: application/json
```

Body:

```json
{
  "action": "buy",
  "symbol": "BTCUSDT",
  "price": 79844.01,
  "risk_percentage": 1,
  "source": "python-ml"
}
```

Si no hay sesión activa, el webhook responderá error y notificará a Telegram.

## Python ML

Usa Python 3.12 recomendado.

```bash
cd ml
py -3.12 -m venv .venv
source .venv/Scripts/activate
python -m pip install -r requirements.txt
python ml_signal_engine.py
```

Si ejecutas desde la raíz del proyecto:

```bash
python ml/ml_signal_engine.py
```

## Importante

Esto es una arquitectura base para pruebas y desarrollo. No garantiza rentabilidad. Usa Binance Testnet antes de cualquier operación real.
