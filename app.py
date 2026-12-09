import os
import re
from pathlib import Path

import yfinance as yf
from flask import Flask, jsonify, request
from flask_cors import CORS

PUBLIC_DIR = Path(__file__).resolve().parent / "public"

# Yahoo only serves ~7 days of 1m data; daily candles need a longer window
# so the indicators have enough history to warm up.
PERIOD_BY_INTERVAL = {
    "1m": "7d",
    "5m": "7d",
    "15m": "7d",
    "30m": "7d",
    "1d": "1y",
}
SYMBOL_RE = re.compile(r"^[A-Z0-9.\-=^]{1,20}$")
OHLC = ["Open", "High", "Low", "Close"]

app = Flask(__name__, static_folder=str(PUBLIC_DIR), static_url_path="")
CORS(app, resources={r"/api/*": {"origins": "*"}})


@app.route("/")
def index():
    return app.send_static_file("index.html")


@app.route("/api/health")
def health():
    return jsonify({"status": "ok"})


@app.route("/api/ohlcv")
def get_ohlcv():
    symbol = request.args.get("symbol", "BTC-USD").strip().upper()
    interval = request.args.get("interval", "5m").strip().lower()

    if not SYMBOL_RE.match(symbol):
        return jsonify({"error": "Invalid symbol. Try: BTC-USD, AAPL, EURUSD=X"}), 400
    if interval not in PERIOD_BY_INTERVAL:
        allowed = ", ".join(PERIOD_BY_INTERVAL)
        return jsonify({"error": f"Invalid interval. Use one of: {allowed}"}), 400

    try:
        df = yf.Ticker(symbol).history(
            period=PERIOD_BY_INTERVAL[interval], interval=interval, auto_adjust=True
        )
    except Exception:
        app.logger.exception("Yahoo Finance request failed for %s (%s)", symbol, interval)
        return jsonify({"error": "Could not reach the market data provider. Try again shortly."}), 502

    if not df.empty:
        # Drop incomplete rows and the all-zero placeholder candles Yahoo
        # occasionally emits, which would otherwise spike the chart to zero.
        df = df.dropna(subset=OHLC)
        df = df[(df[OHLC] != 0).any(axis=1)]

    if df.empty:
        return jsonify({"error": f"No data found for '{symbol}'. Try: BTC-USD, AAPL, EURUSD=X"}), 404

    idx = df.index
    if interval == "1d":
        # Daily candles: keep the exchange's calendar date.
        if idx.tz is not None:
            idx = idx.tz_localize(None)
        dates = idx.strftime("%Y-%m-%d")
    else:
        # Intraday candles: send UTC; the browser converts to local time.
        if idx.tz is not None:
            idx = idx.tz_convert("UTC").tz_localize(None)
        dates = idx.strftime("%Y-%m-%d %H:%M")

    prices = df[OHLC].astype(float).round(6)
    if "Volume" in df.columns:
        volumes = df["Volume"].fillna(0).astype("int64").tolist()
    else:
        volumes = [0] * len(df)

    records = [
        {"date": d, "open": o, "high": h, "low": l, "close": c, "volume": v}
        for d, (o, h, l, c), v in zip(dates, prices.itertuples(index=False, name=None), volumes)
    ]

    return jsonify({
        "symbol": symbol,
        "interval": interval,
        "count": len(records),
        "data": records,
    })


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=False)
