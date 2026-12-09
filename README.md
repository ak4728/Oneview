# OneView — Live Intraday

A single-page dashboard that charts live stock, crypto and forex prices from Yahoo Finance and overlays SuperTrend buy/sell signals and Smart Money Concepts (BOS / CHoCH / order blocks).

<img width="1886" height="891" alt="OneView screenshot" src="https://github.com/user-attachments/assets/c3827e1e-1877-4780-bb0d-0c04e2c27688" />

> **Disclaimer:** OneView is an educational tool. Market data may be delayed or inaccurate, and nothing it shows is financial advice.

## Features

- SuperTrend with configurable ATR period, multiplier, ATR method (Wilder RMA or SMA) and confirmation bars
- Smart Money overlays: break of structure, change of character and unmitigated order blocks
- Candlestick or line chart with a crosshair readout (open, high, low, close, SuperTrend) and a price axis that rescales to what is on screen
- Intervals from 1 minute to 1 day, with range filters (all, last day, last 24 hours)
- Watchlist of quick tickers plus your own favorites
- Zoom and pan, optional 60-second auto-refresh, and a signal log
- Light and dark themes (follows your system, with a toggle)
- Settings and favorites are remembered in your browser's local storage

## Quick start

Requires Python 3.12 or newer.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Open <http://localhost:5000>. Set the `PORT` environment variable to use a different port.

On Windows, `run_server.bat` does the same thing (it activates `.venv` if one exists):

```powershell
.\run_server.bat         # port 5000
.\run_server.bat 8000    # port 8000
```

## Project layout

| Path | Purpose |
| --- | --- |
| `app.py` | Flask server: serves the frontend and the `/api/ohlcv` data endpoint |
| `public/` | The frontend (`index.html`, `styles.css`, `main.js`) — plain HTML/CSS/JS, no build step |
| `server/` | Optional Node/TypeScript server with the same API, as an alternative to Flask |
| `client/` | Experimental React + Vite scaffold; not used by the app yet |
| `render.yaml` | Render deployment config for the Flask server |

## Alternative: Node server

The Node server exposes the same API and serves the same frontend. Requires Node 18 or newer.

```bash
npm --prefix server install
npm --prefix server run dev      # http://localhost:4000, restarts on change
```

For a production-style run:

```bash
npm --prefix server run build
npm --prefix server start
```

## API

```
GET /api/ohlcv?symbol=BTC-USD&interval=5m
```

| Parameter | Values | Default |
| --- | --- | --- |
| `symbol` | Any Yahoo Finance ticker, e.g. `AAPL`, `BTC-USD`, `EURUSD=X` | `BTC-USD` |
| `interval` | `1m`, `5m`, `15m`, `30m`, `1d` | `5m` |

Intraday intervals return the last 7 days; `1d` returns the last year.

```json
{
  "symbol": "BTC-USD",
  "interval": "5m",
  "count": 1793,
  "data": [
    { "date": "2026-12-02 00:00", "open": 58894.2, "high": 58913.5, "low": 58867.0, "close": 58870.08, "volume": 0 }
  ]
}
```

- Intraday `date` values are UTC (`YYYY-MM-DD HH:MM`); the browser converts them to your local time.
- Daily `date` values are the exchange's calendar date (`YYYY-MM-DD`).
- Errors return `{ "error": "..." }` with status 400 (bad parameters), 404 (no data for the symbol) or 502 (Yahoo Finance unreachable).

`GET /api/health` returns `{ "status": "ok" }`.

## Deploy to Render

1. Fork or push this repository to GitHub.
2. In Render, create a new **Blueprint** and point it at the repository.
3. Render reads `render.yaml`, installs the requirements and starts the app with gunicorn.

Free Render instances sleep after inactivity, so the first request after idle can take around 30 seconds.

## Troubleshooting

- **"Could not reach the market data provider"** — Yahoo Finance rate-limits or occasionally blocks requests, especially from cloud hosts. Wait a moment and retry; upgrading `yfinance` (`pip install -U yfinance`) fixes most persistent failures.
- **"No data found"** — check the ticker on [finance.yahoo.com](https://finance.yahoo.com). Crypto needs a `-USD` suffix and forex needs `=X`.
- **"No candles left after filter"** — set **Range** back to `All`.
- **Port already in use** — stop the other process or pick another port with `PORT`.
