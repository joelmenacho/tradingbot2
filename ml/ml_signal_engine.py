"""
Motor predictivo ML para Trading Bot Telegram + Binance.

Qué hace:
1. Descarga velas históricas de Binance.
2. Construye features técnicos: RSI, MACD, Bollinger Bands, volumen relativo.
3. Crea target: 1 si el precio sube más de 1% en las próximas 3 velas; 0 si no.
4. Entrena RandomForestClassifier.
5. Ejecuta un loop 24/7 que evalúa el mercado.
6. Si detecta oportunidad, puede:
   - Enviar alerta directa a Telegram.
   - O enviar señal al webhook Node.js si ML_DRY_RUN=false.

Modo recomendado mientras Binance Testnet está en mantenimiento:
- ML_USE_TESTNET=false
- ML_DRY_RUN=true
- ML_SEND_TELEGRAM_ALERTS=true

Advertencia:
Este script es una arquitectura base para investigación y pruebas.
No garantiza rentabilidad.
"""

import os
import time
import logging
from pathlib import Path
from dataclasses import dataclass
from typing import List, Tuple

from requests.exceptions import ReadTimeout, ConnectionError, Timeout
from binance.exceptions import BinanceAPIException, BinanceRequestException

import joblib
import numpy as np
import pandas as pd
import requests
import schedule
from dotenv import load_dotenv
from binance.client import Client
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import classification_report, accuracy_score, roc_auc_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

try:
    import pandas_ta as ta
    HAS_PANDAS_TA = True
except Exception:
    HAS_PANDAS_TA = False


# ============================================================
# LOGGING
# ============================================================

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(message)s",
)

logger = logging.getLogger(__name__)


# ============================================================
# CARGA DE .ENV PRINCIPAL
# ============================================================

ROOT_DIR = Path(__file__).resolve().parents[1]
ENV_PATH = ROOT_DIR / ".env"

load_dotenv(dotenv_path=ENV_PATH, override=True)

logging.info("Cargando .env desde: %s", ENV_PATH)
logging.info("ML_USE_TESTNET leído: %s", os.getenv("ML_USE_TESTNET"))
logging.info("ML_DRY_RUN leído: %s", os.getenv("ML_DRY_RUN"))
logging.info("ML_SEND_TELEGRAM_ALERTS leído: %s", os.getenv("ML_SEND_TELEGRAM_ALERTS"))


# ============================================================
# SETTINGS
# ============================================================

@dataclass
class Settings:
    symbol: str = os.getenv("ML_SYMBOL", "BTCUSDT")
    interval: str = os.getenv("ML_INTERVAL", "1h")
    lookback: str = os.getenv("ML_LOOKBACK", "1 year ago UTC")

    risk_percentage: float = float(os.getenv("ML_RISK_PERCENTAGE", "2"))
    probability_threshold: float = float(os.getenv("ML_PROBABILITY_THRESHOLD", "0.65"))
    poll_seconds: int = int(os.getenv("ML_POLL_SECONDS", "600"))

    webhook_url: str = os.getenv("ML_WEBHOOK_URL", "http://localhost:3000/webhook/signal")
    webhook_api_key: str = os.getenv("ML_WEBHOOK_API_KEY", "mi_token_secreto_super_seguro")

    # Para predicciones reales públicas usar false.
    # Esto NO ejecuta órdenes. Solo descarga datos públicos.
    use_testnet: bool = os.getenv("ML_USE_TESTNET", "false").strip().lower() == "true"

    # Si true, NO manda orden al webhook. Solo alerta/log.
    dry_run: bool = os.getenv("ML_DRY_RUN", "true").strip().lower() == "true"

    # Si true, manda alerta directa a Telegram cuando detecta oportunidad.
    send_telegram_alerts: bool = os.getenv("ML_SEND_TELEGRAM_ALERTS", "true").strip().lower() == "true"

    telegram_bot_token: str = os.getenv("TELEGRAM_BOT_TOKEN", "")
    telegram_admin_chat_id: str = os.getenv("TELEGRAM_ADMIN_CHAT_ID", "")

    model_path: str = os.path.join(os.path.dirname(__file__), "models", "rf_model.joblib")

    # Red/estabilidad Binance
    binance_timeout: int = int(os.getenv("ML_BINANCE_TIMEOUT", "30"))
    binance_max_retries: int = int(os.getenv("ML_BINANCE_MAX_RETRIES", "5"))
    binance_retry_sleep_seconds: int = int(os.getenv("ML_BINANCE_RETRY_SLEEP_SECONDS", "3"))


FEATURE_COLUMNS: List[str] = [
    "rsi_14",
    "macd",
    "macd_signal",
    "macd_hist",
    "bb_lower",
    "bb_middle",
    "bb_upper",
    "bb_width",
    "volume_relative",
    "return_1",
    "return_3",
    "volatility_10",
]


# ============================================================
# BINANCE CLIENT
# ============================================================

def create_binance_client(settings: Settings) -> Client:
    """
    Crea cliente Binance.

    Si ML_USE_TESTNET=false:
    - Usa Binance real SOLO para datos públicos.
    - No necesita API Key.
    - No ejecuta órdenes desde Python.

    Si ML_USE_TESTNET=true:
    - Intenta usar Spot Testnet.
    - Si Testnet está en mantenimiento, usa fallback real público.
    """
    max_retries = 3

    api_key = os.getenv("BINANCE_API_KEY", "")
    api_secret = os.getenv("BINANCE_API_SECRET", "")

    if not settings.use_testnet:
        logging.info(
            "Usando Binance real SOLO para datos públicos. "
            "No se ejecutan órdenes desde Python."
        )
        return Client(api_key="", api_secret="", testnet=False, requests_params={"timeout": settings.binance_timeout})

    for attempt in range(1, max_retries + 1):
        try:
            logging.info(
                "Creando cliente Binance Testnet. intento=%s/%s",
                attempt,
                max_retries
            )

            client = Client(
                api_key=api_key,
                api_secret=api_secret,
                testnet=True,
                requests_params={"timeout": settings.binance_timeout}
            )

            logging.info("Cliente Binance Testnet creado correctamente.")
            return client

        except Exception as error:
            logging.warning(
                "No se pudo crear cliente Binance Testnet intento %s/%s: %s",
                attempt,
                max_retries,
                error
            )
            time.sleep(3)

    logging.warning(
        "Binance Testnet no respondió. "
        "Usando Binance real SOLO para datos públicos."
    )

    return Client(api_key="", api_secret="", testnet=False, requests_params={"timeout": settings.binance_timeout})


# ============================================================
# DATA DOWNLOAD
# ============================================================

def download_klines(client: Client, symbol: str, interval: str, lookback: str) -> pd.DataFrame:
    """
    Descarga velas históricas y retorna un DataFrame OHLCV limpio.

    Versión resistente a errores temporales de red:
    - ReadTimeout
    - ConnectionError
    - BinanceRequestException
    - BinanceAPIException

    Si Binance demora o corta la conexión, reintenta con espera progresiva.
    """
    settings = Settings()
    raw_klines = None

    for attempt in range(1, settings.binance_max_retries + 1):
        try:
            logging.info(
                "Descargando klines: symbol=%s interval=%s lookback=%s intento=%s/%s",
                symbol,
                interval,
                lookback,
                attempt,
                settings.binance_max_retries
            )

            raw_klines = client.get_historical_klines(
                symbol=symbol,
                interval=interval,
                start_str=lookback
            )

            if raw_klines:
                break

            logging.warning(
                "Binance devolvió respuesta vacía. intento=%s/%s",
                attempt,
                settings.binance_max_retries
            )

        except (ReadTimeout, Timeout, ConnectionError, BinanceRequestException, BinanceAPIException) as error:
            logging.warning(
                "Error temporal descargando klines Binance: %s | intento %s/%s",
                error,
                attempt,
                settings.binance_max_retries
            )

        except Exception as error:
            logging.exception(
                "Error inesperado descargando klines Binance: %s | intento %s/%s",
                error,
                attempt,
                settings.binance_max_retries
            )

        if attempt < settings.binance_max_retries:
            sleep_seconds = settings.binance_retry_sleep_seconds * attempt
            logging.info("Reintentando descarga en %s segundos...", sleep_seconds)
            time.sleep(sleep_seconds)

    if not raw_klines:
        raise RuntimeError(
            "Binance no devolvió datos históricos después de varios intentos. "
            "Se omite este ciclo para evitar caída del bot."
        )

    columns = [
        "open_time",
        "open",
        "high",
        "low",
        "close",
        "volume",
        "close_time",
        "quote_asset_volume",
        "number_of_trades",
        "taker_buy_base_volume",
        "taker_buy_quote_volume",
        "ignore"
    ]

    df = pd.DataFrame(raw_klines, columns=columns)

    numeric_cols = [
        "open",
        "high",
        "low",
        "close",
        "volume",
        "quote_asset_volume",
        "number_of_trades"
    ]

    for col in numeric_cols:
        df[col] = pd.to_numeric(df[col], errors="coerce")

    df["open_time"] = pd.to_datetime(df["open_time"], unit="ms", utc=True)
    df["close_time"] = pd.to_datetime(df["close_time"], unit="ms", utc=True)

    df = df[
        [
            "open_time",
            "open",
            "high",
            "low",
            "close",
            "volume",
            "close_time"
        ]
    ]

    df = df.dropna().reset_index(drop=True)

    return df


# ============================================================
# INDICADORES
# ============================================================

def find_column_by_prefix(df: pd.DataFrame, prefix: str) -> str:
    """
    Busca una columna generada por pandas_ta usando prefijo flexible.
    """
    matches = [col for col in df.columns if str(col).startswith(prefix)]

    if not matches:
        raise KeyError(
            f"No se encontró columna con prefijo {prefix}. "
            f"Columnas: {list(df.columns)}"
        )

    return matches[0]


def add_indicators_with_pandas_ta(df: pd.DataFrame) -> pd.DataFrame:
    """
    Feature engineering usando pandas_ta con nombres de columnas flexibles.
    """
    df = df.copy()

    df["rsi_14"] = ta.rsi(df["close"], length=14)

    macd_df = ta.macd(df["close"], fast=12, slow=26, signal=9)

    if macd_df is None or macd_df.empty:
        raise ValueError("pandas_ta no pudo calcular MACD.")

    df["macd"] = macd_df[find_column_by_prefix(macd_df, "MACD_")]
    df["macd_signal"] = macd_df[find_column_by_prefix(macd_df, "MACDs_")]
    df["macd_hist"] = macd_df[find_column_by_prefix(macd_df, "MACDh_")]

    bb_df = ta.bbands(df["close"], length=20, std=2)

    if bb_df is None or bb_df.empty:
        raise ValueError("pandas_ta no pudo calcular Bandas de Bollinger.")

    df["bb_lower"] = bb_df[find_column_by_prefix(bb_df, "BBL_")]
    df["bb_middle"] = bb_df[find_column_by_prefix(bb_df, "BBM_")]
    df["bb_upper"] = bb_df[find_column_by_prefix(bb_df, "BBU_")]

    return df


def add_indicators_fallback(df: pd.DataFrame) -> pd.DataFrame:
    """
    Fallback sin pandas_ta para que el script no muera si la librería falla en Windows.
    """
    df = df.copy()

    delta = df["close"].diff()

    gain = delta.where(delta > 0, 0.0).rolling(14).mean()
    loss = (-delta.where(delta < 0, 0.0)).rolling(14).mean()

    rs = gain / loss.replace(0, np.nan)

    df["rsi_14"] = 100 - (100 / (1 + rs))

    ema_fast = df["close"].ewm(span=12, adjust=False).mean()
    ema_slow = df["close"].ewm(span=26, adjust=False).mean()

    df["macd"] = ema_fast - ema_slow
    df["macd_signal"] = df["macd"].ewm(span=9, adjust=False).mean()
    df["macd_hist"] = df["macd"] - df["macd_signal"]

    df["bb_middle"] = df["close"].rolling(20).mean()
    bb_std = df["close"].rolling(20).std()

    df["bb_upper"] = df["bb_middle"] + 2 * bb_std
    df["bb_lower"] = df["bb_middle"] - 2 * bb_std

    return df


def build_features(df: pd.DataFrame) -> pd.DataFrame:
    """
    Crea indicadores técnicos y variables numéricas para el modelo.
    """
    if HAS_PANDAS_TA:
        try:
            df = add_indicators_with_pandas_ta(df)
        except Exception as error:
            logging.warning(
                "pandas_ta falló calculando indicadores. Usando fallback. Error: %s",
                error
            )
            df = add_indicators_fallback(df)
    else:
        logging.warning("pandas_ta no disponible. Usando indicadores fallback.")
        df = add_indicators_fallback(df)

    df["bb_width"] = (df["bb_upper"] - df["bb_lower"]) / df["bb_middle"]
    df["volume_relative"] = df["volume"] / df["volume"].rolling(20).mean()

    df["return_1"] = df["close"].pct_change(1)
    df["return_3"] = df["close"].pct_change(3)
    df["volatility_10"] = df["return_1"].rolling(10).std()

    return df


# ============================================================
# TARGET Y DATASET
# ============================================================

def create_target(
    df: pd.DataFrame,
    future_candles: int = 3,
    threshold: float = 0.01
) -> pd.DataFrame:
    """
    Target = 1 si el máximo precio futuro en las próximas N velas supera
    en más de 1% el close actual.
    Target = 0 si no lo hace.
    """
    df = df.copy()

    future_max = (
        df["high"]
        .shift(-1)
        .rolling(window=future_candles)
        .max()
        .shift(-(future_candles - 1))
    )

    df["future_return"] = (future_max - df["close"]) / df["close"]
    df["target"] = (df["future_return"] > threshold).astype(int)

    return df


def prepare_dataset(df: pd.DataFrame) -> Tuple[pd.DataFrame, pd.Series]:
    """
    Limpia nulos y separa X/y.
    """
    df = build_features(df)
    df = create_target(df)
    df = df.dropna().reset_index(drop=True)

    X = df[FEATURE_COLUMNS]
    y = df["target"]

    return X, y


# ============================================================
# MODEL
# ============================================================

def train_model(X: pd.DataFrame, y: pd.Series) -> Pipeline:
    """
    Entrena un modelo base Random Forest para clasificación binaria.
    """
    X_train, X_test, y_train, y_test = train_test_split(
        X,
        y,
        test_size=0.2,
        shuffle=False
    )

    model = Pipeline(steps=[
        ("scaler", StandardScaler()),
        ("classifier", RandomForestClassifier(
            n_estimators=250,
            max_depth=8,
            min_samples_leaf=10,
            random_state=42,
            class_weight="balanced",
            n_jobs=-1
        ))
    ])

    model.fit(X_train, y_train)

    y_pred = model.predict(X_test)
    y_prob = model.predict_proba(X_test)[:, 1]

    logging.info("Accuracy test: %.4f", accuracy_score(y_test, y_pred))

    try:
        logging.info("ROC AUC test: %.4f", roc_auc_score(y_test, y_prob))
    except Exception:
        logging.warning("No se pudo calcular ROC AUC.")

    logging.info("Reporte de clasificación:\n%s", classification_report(y_test, y_pred))

    return model


def save_model(model: Pipeline, path: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    joblib.dump(model, path)
    logging.info("Modelo guardado en %s", path)


def load_model(path: str) -> Pipeline:
    return joblib.load(path)


def train_and_save(settings: Settings) -> Pipeline:
    client = create_binance_client(settings)
    df = download_klines(client, settings.symbol, settings.interval, settings.lookback)

    X, y = prepare_dataset(df)

    if len(X) < 200:
        raise RuntimeError(
            "Dataset demasiado pequeño para entrenar. Usa más histórico o intervalos menores."
        )

    model = train_model(X, y)
    save_model(model, settings.model_path)

    return model


# ============================================================
# PREDICCIÓN
# ============================================================

def get_latest_feature_row(
    client: Client,
    settings: Settings
) -> Tuple[pd.DataFrame, float]:
    """
    Descarga datos recientes y prepara la última fila cerrada para predicción.
    """
    df = download_klines(
        client,
        settings.symbol,
        settings.interval,
        "90 days ago UTC"
    )

    df = build_features(df).dropna().reset_index(drop=True)

    if len(df) < 50:
        raise RuntimeError("No hay suficientes velas recientes para predecir.")

    latest = df.iloc[-1]

    latest_features = latest[FEATURE_COLUMNS].to_frame().T
    current_price = float(latest["close"])

    return latest_features, current_price


# ============================================================
# HTTP HELPERS
# ============================================================

def safe_post_json(url: str, payload: dict, headers: dict | None = None, timeout: int = 20, max_retries: int = 3):
    """
    POST JSON con reintentos básicos para Telegram/Webhook.
    Evita que un timeout temporal mate el loop del bot.
    """
    headers = headers or {}

    for attempt in range(1, max_retries + 1):
        try:
            return requests.post(
                url,
                json=payload,
                headers=headers,
                timeout=timeout
            )
        except (ReadTimeout, Timeout, ConnectionError) as error:
            logging.warning(
                "HTTP POST temporalmente falló: %s | intento %s/%s | url=%s",
                error,
                attempt,
                max_retries,
                url
            )
            if attempt == max_retries:
                raise
            time.sleep(2 * attempt)


# ============================================================
# ALERTAS / WEBHOOK
# ============================================================

def send_signal_to_webhook(settings: Settings, price: float, probability: float) -> dict:
    """
    Envía POST seguro al webhook Node.js.
    Solo debe usarse cuando ML_DRY_RUN=false.
    """
    payload = {
        "action": "buy",
        "symbol": settings.symbol,
        "price": price,
        "risk_percentage": settings.risk_percentage,
        "source": "python-ml",
        "probability": round(float(probability), 4)
    }

    headers = {
        "Content-Type": "application/json",
        "x-api-key": settings.webhook_api_key
    }

    logging.info("Enviando señal webhook: %s", payload)

    response = safe_post_json(
        settings.webhook_url,
        payload=payload,
        headers=headers,
        timeout=20,
        max_retries=3
    )

    try:
        response_json = response.json()
    except Exception:
        response_json = {"raw": response.text}

    if response.status_code >= 400:
        raise RuntimeError(
            f"Webhook rechazó la señal: status={response.status_code} body={response_json}"
        )

    return response_json


def send_telegram_alert(settings: Settings, price: float, probability: float) -> None:
    """
    Envía alerta directa a Telegram sin ejecutar orden.
    Sirve para modo observador / dry run.
    """
    if not settings.send_telegram_alerts:
        return

    if not settings.telegram_bot_token or not settings.telegram_admin_chat_id:
        logging.warning(
            "No se enviará alerta Telegram: faltan TELEGRAM_BOT_TOKEN o TELEGRAM_ADMIN_CHAT_ID."
        )
        return

    message = "\n".join([
        "📡 Señal ML detectada",
        "",
        f"Par: {settings.symbol}",
        f"Temporalidad: {settings.interval}",
        f"Precio actual: {price:.2f}",
        f"Probabilidad: {probability:.4f}",
        f"Threshold: {settings.probability_threshold:.4f}",
        f"Riesgo sugerido: {settings.risk_percentage}%",
        "",
        "Modo: SOLO ALERTA / DRY RUN",
        "No se ejecutó ninguna orden.",
        "",
        "Revisa manualmente antes de operar."
    ])

    url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage"

    response = safe_post_json(
        url,
        payload={
            "chat_id": settings.telegram_admin_chat_id,
            "text": message
        },
        timeout=15,
        max_retries=3
    )

    if response.status_code >= 400:
        logging.warning(
            "Telegram rechazó alerta: %s %s",
            response.status_code,
            response.text
        )
    else:
        logging.info("Alerta Telegram enviada correctamente.")


def evaluate_market_once(
    client: Client,
    model: Pipeline,
    settings: Settings
) -> None:
    """
    Evalúa el mercado una vez y dispara alerta/webhook si la probabilidad supera el umbral.
    """
    latest_features, current_price = get_latest_feature_row(client, settings)

    probability = float(model.predict_proba(latest_features)[0][1])
    prediction = int(probability >= settings.probability_threshold)

    logging.info(
        "Predicción %s | price=%.4f | probability=%.4f | threshold=%.4f",
        settings.symbol,
        current_price,
        probability,
        settings.probability_threshold
    )

    if prediction == 1:
        logging.info(
            "OPORTUNIDAD DETECTADA: %s price=%.4f probability=%.4f",
            settings.symbol,
            current_price,
            probability
        )

        send_telegram_alert(settings, current_price, probability)

        if settings.dry_run:
            logging.info("ML_DRY_RUN=true. No se enviará orden al webhook.")
            return

        result = send_signal_to_webhook(settings, current_price, probability)
        logging.info("Webhook OK: %s", result)

    else:
        logging.info("Sin señal. Probabilidad insuficiente.")


# ============================================================
# LOOP 24/7
# ============================================================

def run_live_loop(settings: Settings) -> None:
    client = create_binance_client(settings)

    if os.path.exists(settings.model_path):
        logging.info("Cargando modelo existente: %s", settings.model_path)
        model = load_model(settings.model_path)
    else:
        logging.info("No existe modelo. Entrenando desde cero...")

        model = None
        for attempt in range(1, settings.binance_max_retries + 1):
            try:
                model = train_and_save(settings)
                break
            except Exception as exc:
                logging.exception(
                    "No se pudo entrenar el modelo en el intento %s/%s: %s",
                    attempt,
                    settings.binance_max_retries,
                    exc
                )
                if attempt < settings.binance_max_retries:
                    sleep_seconds = settings.binance_retry_sleep_seconds * attempt
                    logging.info("Reintentando entrenamiento en %s segundos...", sleep_seconds)
                    time.sleep(sleep_seconds)

        if model is None:
            raise RuntimeError(
                "No se pudo cargar ni entrenar modelo. "
                "Revisa conexión Binance o conserva un modelo joblib existente."
            )

    def job():
        try:
            evaluate_market_once(client, model, settings)
        except Exception as exc:
            logging.exception("Error evaluando mercado: %s", exc)

    job()

    schedule.every(settings.poll_seconds).seconds.do(job)

    logging.info("Loop 24/7 iniciado. Cada %s segundos.", settings.poll_seconds)

    while True:
        schedule.run_pending()
        time.sleep(1)


def main():
    settings = Settings()
    logging.info("Configuración ML: %s", settings)
    run_live_loop(settings)


if __name__ == "__main__":
    main()