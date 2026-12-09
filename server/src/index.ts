import express from 'express'
import cors from 'cors'
import path from 'path'
import YahooFinance from 'yahoo-finance2'

const yahooFinance = new YahooFinance()

const PUBLIC_DIR = path.resolve(__dirname, '..', '..', 'public')
const DAY_MS = 24 * 60 * 60 * 1000

// Yahoo only serves ~7 days of 1m data; daily candles need a longer window
// so the indicators have enough history to warm up.
const LOOKBACK_DAYS = { '1m': 7, '5m': 7, '15m': 7, '30m': 7, '1d': 365 } as const
type Interval = keyof typeof LOOKBACK_DAYS
const SYMBOL_RE = /^[A-Z0-9.\-=^]{1,20}$/

function isInterval(value: string): value is Interval {
  return Object.prototype.hasOwnProperty.call(LOOKBACK_DAYS, value)
}

const round6 = (n: number) => Number(n.toFixed(6))

const app = express()
app.use('/api', cors())
app.use(express.static(PUBLIC_DIR))

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' })
})

app.get('/api/ohlcv', async (req, res) => {
  const symbol = String(req.query.symbol ?? 'BTC-USD').trim().toUpperCase()
  const interval = String(req.query.interval ?? '5m').trim().toLowerCase()

  if (!SYMBOL_RE.test(symbol)) {
    return res.status(400).json({ error: 'Invalid symbol. Try: BTC-USD, AAPL, EURUSD=X' })
  }
  if (!isInterval(interval)) {
    return res.status(400).json({ error: `Invalid interval. Use one of: ${Object.keys(LOOKBACK_DAYS).join(', ')}` })
  }

  const period2 = new Date()
  const period1 = new Date(period2.getTime() - LOOKBACK_DAYS[interval] * DAY_MS)

  let chart
  try {
    chart = await yahooFinance.chart(symbol, { period1, period2, interval, includePrePost: false })
  } catch (err) {
    console.error(`Yahoo Finance request failed for ${symbol} (${interval})`, err)
    const notFound = /no data found|not found|delisted/i.test(String((err as Error)?.message ?? ''))
    return notFound
      ? res.status(404).json({ error: `No data found for '${symbol}'. Try: BTC-USD, AAPL, EURUSD=X` })
      : res.status(502).json({ error: 'Could not reach the market data provider. Try again shortly.' })
  }

  // Daily candles keep the exchange's calendar date; intraday candles are
  // sent as UTC and converted to local time in the browser.
  const daily = interval === '1d'
  const offsetMs = daily ? (chart.meta?.gmtoffset ?? 0) * 1000 : 0

  const records = []
  for (const row of chart.quotes ?? []) {
    const { open, high, low, close } = row
    if (open == null || high == null || low == null || close == null) continue
    // Yahoo occasionally emits placeholder rows with OHLC all zero.
    if (open === 0 && high === 0 && low === 0 && close === 0) continue

    const iso = new Date(row.date.getTime() + offsetMs).toISOString()
    records.push({
      date: daily ? iso.slice(0, 10) : iso.replace('T', ' ').slice(0, 16),
      open: round6(open),
      high: round6(high),
      low: round6(low),
      close: round6(close),
      volume: Math.trunc(row.volume ?? 0),
    })
  }

  if (!records.length) {
    return res.status(404).json({ error: `No data found for '${symbol}'. Try: BTC-USD, AAPL, EURUSD=X` })
  }

  return res.json({ symbol, interval, count: records.length, data: records })
})

const port = Number(process.env.PORT) || 4000
app.listen(port, () => {
  console.log(`OneView server running on http://localhost:${port}`)
})
