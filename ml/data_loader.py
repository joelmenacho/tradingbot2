import pandas as pd
import pandas_ta as ta
from binance.client import Client
import datetime

# Inicializamos el cliente de Binance
# Para descargar datos históricos públicos NO necesitamos API Keys, 
# por lo que podemos dejar los parámetros en blanco.
client = Client("", "")

def get_historical_data(symbol="ETHUSDT", interval=Client.KLINE_INTERVAL_1HOUR, lookback="1 year ago UTC"):
    """
    Se conecta a Binance y descarga las velas históricas.
    """
    print(f"📥 Descargando datos de {symbol} ({interval}) desde {lookback}...")
    
    # Descargar datos de Binance
    klines = client.get_historical_klines(symbol, interval, lookback)
    
    # Crear un DataFrame de Pandas (Tabla de datos)
    cols = ['timestamp', 'open', 'high', 'low', 'close', 'volume', 
            'close_time', 'quote_asset_volume', 'number_of_trades', 
            'taker_buy_base_asset_volume', 'taker_buy_quote_asset_volume', 'ignore']
    
    df = pd.DataFrame(klines, columns=cols)
    
    # Limpiar y formatear los datos
    df['timestamp'] = pd.to_datetime(df['timestamp'], unit='ms')
    df.set_index('timestamp', inplace=True)
    
    # Convertir los valores de texto a números decimales (float)
    numeric_cols = ['open', 'high', 'low', 'close', 'volume']
    df[numeric_cols] = df[numeric_cols].apply(pd.to_numeric, axis=1)
    
    # Nos quedamos solo con las columnas que nos importan
    df = df[['open', 'high', 'low', 'close', 'volume']]
    
    print(f"✅ Descarga completa: {len(df)} velas obtenidas.")
    return df

def add_technical_features(df):
    """
    Aplica Feature Engineering: Crea nuevos indicadores matemáticos
    basados en la acción del precio para alimentar a la IA.
    """
    print("🧠 Calculando indicadores técnicos (Feature Engineering)...")
    
    # 1. RSI (Índice de Fuerza Relativa) - Mide sobrecompra/sobreventa
    df.ta.rsi(length=14, append=True)
    
    # 2. MACD - Mide la tendencia y el momentum
    df.ta.macd(fast=12, slow=26, signal=9, append=True)
    
    # 3. Bandas de Bollinger - Miden la volatilidad
    df.ta.bbands(length=20, std=2, append=True)
    
    # 4. EMA (Medias Móviles Exponenciales) - Direccionalidad a corto y mediano plazo
    df.ta.ema(length=9, append=True)
    df.ta.ema(length=21, append=True)
    
    # 5. ATR (Average True Range) - Mide la volatilidad (cuánto se mueve el precio en promedio)
    df.ta.atr(length=14, append=True)

    # Limpieza: Al calcular indicadores (como una media de 20 días), 
    # las primeras 20 filas no tendrán datos completos (NaN). Las eliminamos.
    df.dropna(inplace=True)
    
    print(f"📊 Features calculadas. Columnas finales: {len(df.columns)}")
    return df

# === BLOQUE DE EJECUCIÓN PRINCIPAL ===
if __name__ == "__main__":
    # 1. Obtener datos crudos (Ejemplo: 1 año de Ethereum en velas de 1 hora)
    df_raw = get_historical_data(symbol="ETHUSDT", interval="1h", lookback="1 year ago UTC")
    
    # 2. Agregar la "inteligencia" matemática
    df_features = add_technical_features(df_raw)
    
    # 3. Mostrar las últimas 5 filas para verificar que todo esté correcto
    pd.set_option('display.max_columns', None) # Para que la consola no oculte columnas
    print("\n--- VISUALIZACIÓN DE LOS DATOS PREPARADOS ---")
    print(df_features.tail())