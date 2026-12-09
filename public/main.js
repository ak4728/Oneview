const API_BASE = "";
const PREFS_KEY = "oneview.preferences.v1";
const FAV_KEY = "oneview.favorites.v1";
const LOG_COLLAPSED_KEY = "oneview.signalLogCollapsed.v1";
const THEME_KEY = "oneview.theme.v1";
const PREDEFINED_TICKERS = [
  "BTC-USD", "ETH-USD", "SOL-USD", "AAPL", "TSLA", "NVDA", "MSFT", "EURUSD=X"
];
const CONFIRM_DEFAULTS = { "1m": 10, "5m": 5, "15m": 4, "30m": 3, "1d": 2 };
const INTERVAL_MS = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "30m": 1800e3, "1d": 86400e3 };
const INTERVAL_LABELS = { "1m": "1-minute", "5m": "5-minute", "15m": "15-minute", "30m": "30-minute", "1d": "Daily" };
const SYMBOL_RE = /^[A-Z0-9.\-=^]{1,20}$/;
const AUTO_REFRESH_SECS = 60;
const DEFAULT_VISIBLE = 160;   // most candles shown when a dataset first loads
const MIN_CANDLE_STEP = 4;     // px per candle below which candles fall back to a line

let myChart = null;
let chartState = null;    // what the chart plugin draws from
let hoverIdx = null;      // candle under the crosshair, or null
let countdown = 0;
let countdownInterval = null;
let fetchSeq = 0;

let lastRawCandles = null;
let lastMeta = null;      // { symbol, interval } of the data currently loaded
let lastViewKey = null;   // identifies the dataset the current zoom applies to
let lastCandles = null;
let lastResult = null;
let lastSignals = null;
let lastSmc = null;
let isSignalLogCollapsed = true;

function $(id) { return document.getElementById(id); }

function getRadio(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value;
}

function setRadio(name, value) {
  for (const el of document.querySelectorAll(`input[name="${name}"]`)) {
    if (el.value === value) el.checked = true;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/* ── Storage ──────────────────────────────────────────────────────────── */

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function getPreferences() {
  return {
    symbol: $("symbolInput").value.trim().toUpperCase() || "BTC-USD",
    interval: getRadio("interval"),
    rangeFilter: getRadio("range"),
    chartType: getRadio("chartType"),
    atrPeriod: $("atrPeriod").value,
    multiplier: $("multiplier").value,
    atrMethod: $("atrMethod").value,
    confirmBars: $("confirmBars").value,
    showSignals: $("showSignals").checked,
    highlighting: $("highlighting").checked,
    smcEnabled: $("smcEnabled").checked,
    smcBosChoch: $("smcBosChoch").checked,
    smcOrderBlocks: $("smcOrderBlocks").checked,
    smcOBCount: $("smcOBCount").value,
    smcSwingLen: $("smcSwingLen").value,
    autoRefresh: $("autoRefresh").checked,
  };
}

function applyPreferences() {
  const prefs = loadJSON(PREFS_KEY, null);
  if (!prefs) return;
  if (prefs.symbol) $("symbolInput").value = prefs.symbol;
  if (prefs.interval) setRadio("interval", prefs.interval);
  if (prefs.rangeFilter) setRadio("range", prefs.rangeFilter);
  if (prefs.chartType) setRadio("chartType", prefs.chartType);
  if (prefs.atrPeriod) $("atrPeriod").value = prefs.atrPeriod;
  if (prefs.multiplier) $("multiplier").value = prefs.multiplier;
  if (prefs.atrMethod) $("atrMethod").value = prefs.atrMethod;
  if (prefs.confirmBars) $("confirmBars").value = prefs.confirmBars;
  if (prefs.smcOBCount) $("smcOBCount").value = prefs.smcOBCount;
  if (prefs.smcSwingLen) $("smcSwingLen").value = prefs.smcSwingLen;

  for (const id of ["showSignals", "highlighting", "smcEnabled", "smcBosChoch", "smcOrderBlocks", "autoRefresh"]) {
    if (typeof prefs[id] === "boolean") $(id).checked = prefs[id];
  }
}

function persistPreferences() {
  saveJSON(PREFS_KEY, getPreferences());
}

/* ── Watchlist ────────────────────────────────────────────────────────── */

function normalizeFavorites(list) {
  if (!Array.isArray(list)) return [];
  const symbols = list.map(s => String(s || "").trim().toUpperCase()).filter(s => SYMBOL_RE.test(s));
  return [...new Set(symbols)];
}

function getFavorites() {
  return normalizeFavorites(loadJSON(FAV_KEY, []));
}

function setFavorites(list) {
  saveJSON(FAV_KEY, normalizeFavorites(list));
  renderFavoriteTickers();
}

function addFavorite(symbol) {
  const ticker = String(symbol || "").trim().toUpperCase();
  if (!ticker) return;
  if (!SYMBOL_RE.test(ticker)) {
    setStatus(`"${ticker}" is not a valid ticker symbol.`, "error");
    return;
  }
  const favorites = getFavorites();
  if (!favorites.includes(ticker)) favorites.push(ticker);
  setFavorites(favorites);
}

function removeFavorite(symbol) {
  setFavorites(getFavorites().filter(s => s !== symbol));
}

function clickTicker(symbol) {
  $("symbolInput").value = symbol;
  fetchAndRun();
}

function makeButton(className, text, onClick) {
  const btn = el("button", className, text);
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
}

function activeSymbol() {
  return lastMeta?.symbol || $("symbolInput").value.trim().toUpperCase();
}

function renderPredefinedTickers() {
  const active = activeSymbol();
  $("predefinedTickerList").replaceChildren(...PREDEFINED_TICKERS.map(symbol => (
    makeButton("ticker-chip" + (symbol === active ? " active" : ""), symbol, () => clickTicker(symbol))
  )));
}

// Built with DOM nodes (not innerHTML) because favorites are user-typed text.
function renderFavoriteTickers() {
  const host = $("favoriteTickerList");
  const favorites = getFavorites();
  if (!favorites.length) {
    host.replaceChildren(el("span", "empty-note", "No favorites yet."));
    return;
  }

  const active = activeSymbol();
  host.replaceChildren(...favorites.map(symbol => {
    const chip = el("span", "ticker-chip favorite-chip" + (symbol === active ? " active" : ""));
    const remove = makeButton("chip-remove", "×", () => removeFavorite(symbol));
    remove.title = `Remove ${symbol}`;
    remove.setAttribute("aria-label", `Remove ${symbol} from favorites`);
    chip.append(makeButton("fav-open", symbol, () => clickTicker(symbol)), remove);
    return chip;
  }));
}

/* ── Status & small UI state ──────────────────────────────────────────── */

function setStatus(msg, type = "ok") {
  $("statusRow").className = "status" + (type === "ok" ? "" : ` ${type}`);
  $("statusText").textContent = msg;
}

function setLoading(on) {
  $("mainColumn").classList.toggle("is-loading", on);
  $("refreshBtn").disabled = on;
}

function showEmpty(message) {
  $("chartEmpty").textContent = message || "";
  $("chartEmpty").style.display = message ? "grid" : "none";
}

function loadSignalLogCollapsed() {
  const value = loadJSON(LOG_COLLAPSED_KEY, true);
  return typeof value === "boolean" ? value : true;
}

function setSignalLogCollapsed(collapsed) {
  isSignalLogCollapsed = Boolean(collapsed);
  $("tableScroll").style.display = isSignalLogCollapsed ? "none" : "block";
  $("toggleSignalLogBtn").textContent = isSignalLogCollapsed ? "Show" : "Hide";
  $("toggleSignalLogBtn").setAttribute("aria-expanded", String(!isSignalLogCollapsed));
  saveJSON(LOG_COLLAPSED_KEY, isSignalLogCollapsed);
}

function autoConfirmBars(interval) {
  $("confirmBars").value = CONFIRM_DEFAULTS[interval] || 5;
}

/* ── Dates & numbers ──────────────────────────────────────────────────── */

// The API sends intraday candles as UTC "YYYY-MM-DD HH:MM" and daily candles
// as a bare exchange calendar date "YYYY-MM-DD". Daily dates must be rendered
// in UTC, otherwise they shift to the previous day west of Greenwich.
function isDateOnly(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || "").trim());
}

function parseDate(dateStr) {
  const raw = String(dateStr || "").trim();
  if (!raw) return new Date(NaN);
  if (isDateOnly(raw)) return new Date(`${raw}T00:00:00Z`);

  const isoLike = raw.includes("T") ? raw : raw.replace(" ", "T");
  const hasZone = /[zZ]$|[+\-]\d{2}:?\d{2}$/.test(isoLike);
  return new Date(hasZone ? isoLike : `${isoLike}Z`);
}

function formatDate(dateStr, options) {
  const dt = parseDate(dateStr);
  if (Number.isNaN(dt.getTime())) return String(dateStr || "");
  const dateOnly = isDateOnly(dateStr);
  const opts = { ...options, timeZone: dateOnly ? "UTC" : undefined };
  if (dateOnly) { delete opts.hour; delete opts.minute; }
  return dt.toLocaleString([], opts);
}

const formatLocalDay = d => formatDate(d, { year: "numeric", month: "2-digit", day: "2-digit" });
const formatShortDay = d => formatDate(d, { month: "short", day: "numeric" });
const formatTime = d => formatDate(d, { hour: "numeric", minute: "2-digit" });
const formatLocalDateTime = d => formatDate(d, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Decimal places that suit the instrument: 2 for stocks and large crypto,
// more for forex and sub-dollar coins.
function priceDecimals(price) {
  const p = Math.abs(price);
  if (p >= 50) return 2;
  if (p >= 1) return 4;
  return 6;
}

function fmtPrice(value, decimals) {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtPct(value) {
  return (value >= 0 ? "+" : "−") + Math.abs(value).toFixed(2) + "%";
}

function applyRangeFilter(candles, mode) {
  if (!Array.isArray(candles) || !candles.length) return [];
  if (mode === "all") return candles;

  if (mode === "last-day") {
    const lastDate = formatLocalDay(candles[candles.length - 1].date);
    return candles.filter(c => formatLocalDay(c.date) === lastDate);
  }

  if (mode === "last-24h") {
    const latest = parseDate(candles[candles.length - 1].date).getTime();
    const cutoff = latest - 24 * 60 * 60 * 1000;
    return candles.filter(c => parseDate(c.date).getTime() >= cutoff);
  }

  return candles;
}

/* ── Indicators ───────────────────────────────────────────────────────── */

function calcTR(c) {
  return c.map((d, i) => {
    if (i === 0) return d.high - d.low;
    const p = c[i - 1];
    return Math.max(d.high - d.low, Math.abs(d.high - p.close), Math.abs(d.low - p.close));
  });
}

function calcRMA(vals, period) {
  const r = new Array(vals.length).fill(NaN);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < vals.length; i++) {
    if (isNaN(vals[i])) continue;
    if (cnt < period) {
      sum += vals[i];
      cnt++;
      if (cnt === period) r[i] = sum / period;
    } else {
      r[i] = (r[i - 1] * (period - 1) + vals[i]) / period;
    }
  }
  return r;
}

function calcSMA(vals, period) {
  const r = new Array(vals.length).fill(NaN);
  for (let i = period - 1; i < vals.length; i++) {
    let s = 0;
    for (let j = 0; j < period; j++) s += vals[i - j];
    r[i] = s / period;
  }
  return r;
}

function calcSuperTrend(candles, period, mult, useRMA) {
  const tr = calcTR(candles);
  const atr = useRMA ? calcRMA(tr, period) : calcSMA(tr, period);
  const n = candles.length;
  const up = new Array(n).fill(NaN);
  const dn = new Array(n).fill(NaN);
  const trend = new Array(n).fill(1);

  for (let i = 0; i < n; i++) {
    if (isNaN(atr[i])) continue;
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const rawUp = hl2 - mult * atr[i];
    const rawDn = hl2 + mult * atr[i];
    const prevUp = i > 0 && !isNaN(up[i - 1]) ? up[i - 1] : rawUp;
    const prevDn = i > 0 && !isNaN(dn[i - 1]) ? dn[i - 1] : rawDn;
    const pClose = i > 0 ? candles[i - 1].close : candles[i].close;

    up[i] = pClose > prevUp ? Math.max(rawUp, prevUp) : rawUp;
    dn[i] = pClose < prevDn ? Math.min(rawDn, prevDn) : rawDn;

    const pTrend = i > 0 ? trend[i - 1] : 1;
    if (pTrend === -1 && candles[i].close > prevDn) trend[i] = 1;
    else if (pTrend === 1 && candles[i].close < prevUp) trend[i] = -1;
    else trend[i] = pTrend;
  }

  const st = trend.map((t, i) => t === 1 ? up[i] : dn[i]);
  return { up, dn, trend, st };
}

// True while the newest candle is still trading: its close, and so the trend
// on it, can still change.
function isLastCandleForming(candles, interval) {
  const ms = INTERVAL_MS[interval];
  if (!ms || !candles.length) return false;
  const start = parseDate(candles[candles.length - 1].date).getTime();
  return Number.isFinite(start) && start + ms > Date.now();
}

function extractSignals(candles, result, interval) {
  const confirmBars = Math.max(1, parseInt($("confirmBars").value, 10) || 3);
  const signals = [];
  // A signal is only issued on a closed candle, so it never appears and then
  // vanishes as the live candle moves.
  const n = candles.length - (isLastCandleForming(candles, interval) ? 1 : 0);

  let inFlip = false;
  let flipDir = 0;
  let flipBar = -1;
  let consecutiveCount = 0;

  for (let i = 1; i < n; i++) {
    if (isNaN(result.trend[i]) || isNaN(result.trend[i - 1])) continue;
    const trendChanged = result.trend[i] !== result.trend[i - 1];

    if (trendChanged) {
      inFlip = true;
      flipDir = result.trend[i];
      flipBar = i;
      consecutiveCount = 1;
    } else if (inFlip) {
      consecutiveCount++;
    }

    // Checked on the flip bar too, so "Confirm bars = 1" signals immediately.
    if (inFlip && consecutiveCount >= confirmBars) {
      inFlip = false;
      // A flip that failed to confirm and then reverted would repeat the
      // previous signal; the position it called for never changed.
      const type = flipDir === 1 ? "BUY" : "SELL";
      if (signals.length && signals[signals.length - 1].type === type) continue;
      signals.push({
        i,
        flipBar,
        type,
        date: candles[i].date,
        close: candles[i].close,
        st: result.st[i],
        flipDate: candles[flipBar].date,
      });
    }
  }

  return signals;
}

function calcSMC(candles) {
  const n = candles.length;
  const swingLen = parseInt($("smcSwingLen").value, 10) || 5;
  const obCount = parseInt($("smcOBCount").value, 10) || 5;

  const swingHighs = [];
  const swingLows = [];

  for (let i = swingLen; i < n - swingLen; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= swingLen; k++) {
      if (candles[i].high <= candles[i - k].high || candles[i].high <= candles[i + k].high) isHigh = false;
      if (candles[i].low >= candles[i - k].low || candles[i].low >= candles[i + k].low) isLow = false;
    }
    if (isHigh) swingHighs.push({ i, price: candles[i].high });
    if (isLow) swingLows.push({ i, price: candles[i].low });
  }

  const structures = [];
  let structureBias = null;

  const allSwings = [
    ...swingHighs.map(s => ({ ...s, kind: "high" })),
    ...swingLows.map(s => ({ ...s, kind: "low" })),
  ].sort((a, b) => a.i - b.i);

  let prevHigh = null;
  let prevLow = null;

  for (const swing of allSwings) {
    if (swing.kind === "high") {
      for (let ci = (prevHigh ? prevHigh.i : 0) + 1; ci <= swing.i; ci++) {
        if (prevHigh && candles[ci].close > prevHigh.price) {
          const tag = structureBias === "bear" ? "CHoCH" : "BOS";
          structures.push({ i: ci, type: tag, bias: "bull", level: prevHigh.price, fromI: prevHigh.i });
          structureBias = "bull";
          break;
        }
      }
      prevHigh = swing;
    } else {
      for (let ci = (prevLow ? prevLow.i : 0) + 1; ci <= swing.i; ci++) {
        if (prevLow && candles[ci].close < prevLow.price) {
          const tag = structureBias === "bull" ? "CHoCH" : "BOS";
          structures.push({ i: ci, type: tag, bias: "bear", level: prevLow.price, fromI: prevLow.i });
          structureBias = "bear";
          break;
        }
      }
      prevLow = swing;
    }
  }

  // The loop above only looks for a break of a swing when a later swing of
  // the same kind exists. Check the latest swing high and low against the
  // remaining candles too, so the most recent break shows as it happens.
  const recent = [];
  for (const [swing, bias] of [[prevHigh, "bull"], [prevLow, "bear"]]) {
    if (!swing) continue;
    for (let ci = swing.i + 1; ci < n; ci++) {
      const broke = bias === "bull" ? candles[ci].close > swing.price : candles[ci].close < swing.price;
      if (broke) {
        recent.push({ i: ci, bias, level: swing.price, fromI: swing.i });
        break;
      }
    }
  }
  for (const s of recent.sort((a, b) => a.i - b.i)) {
    const type = structureBias && structureBias !== s.bias ? "CHoCH" : "BOS";
    structures.push({ ...s, type });
    structureBias = s.bias;
  }

  const orderBlocks = [];
  for (const s of structures) {
    if (s.bias === "bull") {
      for (let k = s.i - 1; k >= Math.max(0, s.fromI); k--) {
        if (candles[k].close < candles[k].open) {
          orderBlocks.push({ i: k, bias: "bull", high: candles[k].high, low: candles[k].low, breakI: s.i });
          break;
        }
      }
    } else {
      for (let k = s.i - 1; k >= Math.max(0, s.fromI); k--) {
        if (candles[k].close > candles[k].open) {
          orderBlocks.push({ i: k, bias: "bear", high: candles[k].high, low: candles[k].low, breakI: s.i });
          break;
        }
      }
    }
  }

  for (const ob of orderBlocks) {
    ob.mitigated = false;
    for (let ci = ob.breakI + 1; ci < n; ci++) {
      if (ob.bias === "bull" && candles[ci].low < ob.low) { ob.mitigated = true; break; }
      if (ob.bias === "bear" && candles[ci].high > ob.high) { ob.mitigated = true; break; }
    }
  }

  return {
    structures,
    orderBlocks: orderBlocks.filter(ob => !ob.mitigated).slice(-obCount),
  };
}

/* ── Chart ────────────────────────────────────────────────────────────────
   Chart.js supplies the scales, zoom/pan and events. Everything inside the
   plot (candles, SuperTrend, markers, overlays, crosshair) is drawn by the
   plugin below so it can follow the page theme and the visible window. */

function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = name => cs.getPropertyValue(name).trim();
  return {
    up: v("--up"), down: v("--down"), accent: v("--accent"),
    text: v("--text"), text2: v("--text-2"), text3: v("--text-3"),
    grid: v("--grid"), surface: v("--surface"), font: v("--font"),
  };
}

function visibleRange(chart) {
  const n = chartState.candles.length;
  const { min, max } = chart.scales.x;
  return [Math.max(0, Math.floor(min)), Math.min(n - 1, Math.ceil(max))];
}

// Fit the price axis to what is on screen, so zooming in never leaves the
// candles squashed into a sliver of the plot.
function fitY(chart) {
  const { candles, result, hasTrend } = chartState;
  const [a, b] = visibleRange(chart);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = a; i <= b; i++) {
    lo = Math.min(lo, candles[i].low);
    hi = Math.max(hi, candles[i].high);
    const st = result.st[i];
    if (hasTrend && Number.isFinite(st)) {
      lo = Math.min(lo, st);
      hi = Math.max(hi, st);
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.01 || 1;
  chart.options.scales.y.min = lo - pad;
  chart.options.scales.y.max = hi + pad;
}

function onViewChange({ chart }) {
  fitY(chart);
  chart.update("none");
}

// Latest candles, as many as fit at a readable candle width.
function defaultView(n) {
  const width = $("priceChart").clientWidth || 900;
  const visible = Math.max(40, Math.min(DEFAULT_VISIBLE, Math.floor(width / 7)));
  return { min: Math.max(0, n - visible), max: n - 1 };
}

function setView(view) {
  if (!myChart) return;
  const n = chartState.candles.length;
  const min = Math.max(0, Math.min(view.min, n - 2));
  const max = Math.max(min + 1, Math.min(view.max, n - 1));
  if (min <= 0 && max >= n - 1) myChart.resetZoom("none");
  else myChart.zoomScale("x", { min, max }, "none");
  onViewChange({ chart: myChart });
}

function triangle(ctx, x, y, r, pointsUp) {
  const d = pointsUp ? -1 : 1;
  ctx.beginPath();
  ctx.moveTo(x, y + d * r);
  ctx.lineTo(x - r, y - d * r * 0.8);
  ctx.lineTo(x + r, y - d * r * 0.8);
  ctx.closePath();
}

const plotPlugin = {
  id: "oneviewPlot",
  afterDatasetsDraw(chart) {
    if (!chartState) return;
    const { candles, result, signals, smcData, hasTrend, decimals } = chartState;
    const { ctx, chartArea: { left, right, top, bottom }, scales: { x, y } } = chart;
    const T = themeColors();
    const n = candles.length;
    const [a, b] = visibleRange(chart);
    const step = n > 1 ? x.getPixelForValue(1) - x.getPixelForValue(0) : right - left;
    const px = i => x.getPixelForValue(i);
    const py = v => y.getPixelForValue(v);
    const asCandles = getRadio("chartType") === "candles" && step >= MIN_CANDLE_STEP;
    const smcOn = smcData && $("smcEnabled").checked;

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Order blocks: a soft zone from the block's candle to the right edge.
    if (smcOn && $("smcOrderBlocks").checked) {
      for (const ob of smcData.orderBlocks) {
        const x0 = Math.max(left, px(ob.i) - step / 2);
        const yHi = py(ob.high);
        const h = Math.max(2, py(ob.low) - yHi);
        const color = ob.bias === "bull" ? T.up : T.down;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.11;
        ctx.fillRect(x0, yHi, right - x0, h);
        ctx.globalAlpha = 0.45;
        ctx.fillRect(x0, yHi, right - x0, 1);
        ctx.fillRect(x0, yHi + h - 1, right - x0, 1);
        ctx.globalAlpha = 1;
      }
    }

    // Price: candles when there is room for them, otherwise a line.
    if (asCandles) {
      const bodyW = Math.max(1, Math.min(15, Math.floor(step * 0.7)));
      for (let i = a; i <= b; i++) {
        const c = candles[i];
        const cx = Math.round(px(i));
        const yO = py(c.open);
        const yC = py(c.close);
        ctx.fillStyle = c.close >= c.open ? T.up : T.down;
        ctx.fillRect(cx, py(c.high), 1, Math.max(1, py(c.low) - py(c.high)));
        ctx.fillRect(cx - Math.floor(bodyW / 2), Math.min(yO, yC), bodyW, Math.max(1, Math.abs(yC - yO)));
      }
    } else {
      ctx.beginPath();
      for (let i = a; i <= b; i++) {
        if (i === a) ctx.moveTo(px(i), py(candles[i].close));
        else ctx.lineTo(px(i), py(candles[i].close));
      }
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 2;
      ctx.stroke();

      const wash = ctx.createLinearGradient(0, top, 0, bottom);
      wash.addColorStop(0, T.accent);
      wash.addColorStop(1, "transparent");
      ctx.lineTo(px(b), bottom);
      ctx.lineTo(px(a), bottom);
      ctx.closePath();
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = wash;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // SuperTrend: one stroke per trend run, coloured by direction.
    if (hasTrend) {
      ctx.lineWidth = 2;
      let runStart = -1;
      const flush = end => {
        if (runStart < 0) return;
        ctx.beginPath();
        for (let i = runStart; i <= end; i++) {
          if (i === runStart) ctx.moveTo(px(i), py(result.st[i]));
          else ctx.lineTo(px(i), py(result.st[i]));
        }
        ctx.strokeStyle = result.trend[runStart] === 1 ? T.up : T.down;
        ctx.stroke();
        runStart = -1;
      };
      for (let i = Math.max(0, a - 1); i <= Math.min(n - 1, b + 1); i++) {
        const ok = Number.isFinite(result.st[i]);
        if (runStart >= 0 && (!ok || result.trend[i] !== result.trend[runStart])) flush(i - 1);
        if (ok && runStart < 0) runStart = i;
      }
      flush(Math.min(n - 1, b + 1));
    }

    // Market structure: a level line from the swing to the candle that broke
    // it. The label is placed only where it fits without touching another.
    if (smcOn && $("smcBosChoch").checked) {
      ctx.font = `600 10px ${T.font}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      const placed = [];
      for (const s of smcData.structures) {
        if (s.i < a || s.fromI > b) continue;
        const x0 = px(s.fromI);
        const x1 = px(s.i);
        const yL = py(s.level);
        const bull = s.bias === "bull";
        ctx.strokeStyle = bull ? T.up : T.down;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(s.type === "CHoCH" ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(x0, yL);
        ctx.lineTo(x1, yL);
        ctx.stroke();
        ctx.setLineDash([]);

        // Centre the label on the visible part of the line.
        const vx0 = Math.max(x0, left);
        const vx1 = Math.min(x1, right);
        const w = ctx.measureText(s.type).width;
        if (vx1 - vx0 < w + 10) continue;
        const box = { x: (vx0 + vx1) / 2 - w / 2, y: (bull ? yL - 9 : yL + 9) - 6, w, h: 12 };
        if (placed.some(p => box.x < p.x + p.w + 4 && box.x + box.w + 4 > p.x && box.y < p.y + p.h && box.y + box.h > p.y)) continue;
        placed.push(box);
        ctx.fillStyle = T.text2;
        ctx.fillText(s.type, box.x + w / 2, box.y + 6);
      }
    }

    // Last price: a dotted level line.
    const last = candles[n - 1];
    const yLast = py(last.close);
    ctx.strokeStyle = T.text3;
    ctx.lineWidth = 1;
    ctx.setLineDash([1, 4]);
    ctx.beginPath();
    ctx.moveTo(left, Math.round(yLast) + 0.5);
    ctx.lineTo(right, Math.round(yLast) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);

    // Signals: triangles below (buy) or above (sell) the candle, ringed in
    // the surface colour so they stay legible over candles and lines.
    if ($("showSignals").checked) {
      const r = step < 6 ? 5 : 6.5;
      for (const s of signals) {
        if (s.i < a || s.i > b) continue;
        const buy = s.type === "BUY";
        const cy = buy ? py(candles[s.i].low) + r + 8 : py(candles[s.i].high) - r - 8;
        triangle(ctx, px(s.i), cy, r, buy);
        ctx.strokeStyle = T.surface;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.fillStyle = buy ? T.up : T.down;
        ctx.fill();
      }
    }

    // Trend ribbon along the bottom edge.
    if (hasTrend && $("highlighting").checked) {
      for (let i = a; i <= b; i++) {
        if (!Number.isFinite(result.st[i])) continue;
        ctx.fillStyle = result.trend[i] === 1 ? T.up : T.down;
        ctx.fillRect(px(i) - step / 2, bottom - 3, Math.ceil(step) + 0.5, 3);
      }
    }

    // Crosshair.
    if (hoverIdx != null && hoverIdx >= a && hoverIdx <= b) {
      const hx = Math.round(px(hoverIdx)) + 0.5;
      ctx.strokeStyle = T.text3;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, top);
      ctx.lineTo(hx, bottom);
      ctx.stroke();
      if (!asCandles) {
        ctx.beginPath();
        ctx.arc(px(hoverIdx), py(candles[hoverIdx].close), 4, 0, Math.PI * 2);
        ctx.fillStyle = T.accent;
        ctx.strokeStyle = T.surface;
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();

    // Last-price tag on the price axis (outside the clipped plot).
    if (yLast >= top && yLast <= bottom) {
      const label = fmtPrice(last.close, decimals);
      ctx.save();
      ctx.font = `600 11px ${T.font}`;
      // Wide enough to cover the axis tick it sits on top of.
      const w = Math.max(ctx.measureText(label).width + 10, chart.width - right - 4);
      ctx.fillStyle = T.text;
      ctx.beginPath();
      ctx.roundRect(right + 3, yLast - 9, w, 18, 4);
      ctx.fill();
      ctx.fillStyle = T.surface;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(label, right + 8, yLast + 0.5);
      ctx.restore();
    }
  },
};

function updateReadout() {
  if (!chartState) return;
  const { candles, result, signalAt, hasTrend, decimals } = chartState;
  const i = hoverIdx ?? candles.length - 1;
  const c = candles[i];
  const prev = candles[i - 1];
  const chg = prev && prev.close ? (c.close - prev.close) / prev.close * 100 : 0;

  const item = (label, value, cls) => {
    const span = el("span", null, label);
    span.append(el("b", cls, value));
    return span;
  };

  const parts = [
    el("span", "ro-date", formatLocalDateTime(c.date)),
    item("O", fmtPrice(c.open, decimals)),
    item("H", fmtPrice(c.high, decimals)),
    item("L", fmtPrice(c.low, decimals)),
    item("C", fmtPrice(c.close, decimals)),
    item("Chg", fmtPct(chg), chg >= 0 ? "ro-up" : "ro-down"),
  ];
  if (hasTrend && Number.isFinite(result.st[i])) {
    parts.push(item("SuperTrend", `${fmtPrice(result.st[i], decimals)} ${result.trend[i] === 1 ? "▲" : "▼"}`));
  }
  const signal = signalAt.get(i);
  if (signal) {
    const buy = signal.type === "BUY";
    parts.push(el("b", buy ? "ro-up" : "ro-down", buy ? "▲ Buy signal" : "▼ Sell signal"));
  }
  $("readout").replaceChildren(...parts);
}

function setHover(idx) {
  if (idx === hoverIdx) return;
  hoverIdx = idx;
  updateReadout();
  if (myChart) myChart.draw();
}

function updateLegend() {
  const smcOn = $("smcEnabled").checked;
  const show = {
    signals: $("showSignals").checked,
    ob: smcOn && $("smcOrderBlocks").checked,
    structure: smcOn && $("smcBosChoch").checked,
  };
  for (const li of document.querySelectorAll("[data-legend]")) {
    li.hidden = !show[li.dataset.legend];
  }
}

function renderChart(candles, result, signals, smcData, keepView = false) {
  const n = candles.length;
  // Carry the zoom/pan window across re-renders of the same dataset. If the
  // user is parked at the right edge, follow new candles as they arrive.
  let view = null;
  if (myChart) {
    if (keepView) {
      const oldN = myChart.data.labels.length;
      const { min, max } = myChart.scales.x;
      const shift = max >= oldN - 1 ? n - oldN : 0;
      view = { min: min + shift, max: max + shift };
    }
    myChart.destroy();
  }

  chartState = {
    candles, result, signals, smcData,
    signalAt: new Map(signals.map(s => [s.i, s])),
    hasTrend: Number.isFinite(result.st[n - 1]),
    decimals: priceDecimals(candles[n - 1].close),
  };
  hoverIdx = null;

  const T = themeColors();
  const tickFont = { family: T.font, size: 11 };

  myChart = new Chart($("priceChart").getContext("2d"), {
    type: "line",
    data: {
      labels: candles.map(c => c.date),
      // Invisible: it only gives Chart.js the x positions and y domain.
      datasets: [{ data: candles.map(c => c.close), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      layout: { padding: { top: 6 } },
      onHover(event, _active, chart) {
        const { left, right, top, bottom } = chart.chartArea;
        const inside = event.type !== "mouseout" && event.x >= left && event.x <= right && event.y >= top && event.y <= bottom;
        if (!inside) return setHover(null);
        const idx = Math.round(chart.scales.x.getValueForPixel(event.x));
        setHover(Math.max(0, Math.min(n - 1, idx)));
      },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false },
        zoom: {
          zoom: { wheel: { enabled: true }, pinch: { enabled: true }, mode: "x", onZoom: onViewChange },
          pan: { enabled: true, mode: "x", onPan: onViewChange },
          limits: { x: { minRange: 10 } },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: T.grid },
          // Evenly spaced ticks on stable candle indexes, so labels don't
          // jitter while panning.
          afterBuildTicks(axis) {
            const span = axis.max - axis.min + 1;
            const every = Math.max(1, Math.ceil(span / Math.max(2, Math.floor(axis.width / 96))));
            const ticks = [];
            for (let i = Math.ceil(axis.min / every) * every; i <= axis.max; i += every) ticks.push({ value: i });
            axis.ticks = ticks;
          },
          ticks: {
            color: T.text3,
            font: tickFont,
            maxRotation: 0,
            autoSkip: false,
            // Show the date when the day changes, otherwise just the time.
            callback(value, index, ticks) {
              const c = candles[value];
              if (!c) return "";
              if (isDateOnly(c.date)) return formatShortDay(c.date);
              const prev = index > 0 ? candles[ticks[index - 1].value] : null;
              const day = formatShortDay(c.date);
              return !prev || formatShortDay(prev.date) !== day ? day : formatTime(c.date);
            },
          },
        },
        y: {
          position: "right",
          grid: { color: T.grid },
          border: { display: false },
          ticks: {
            color: T.text3,
            font: tickFont,
            maxTicksLimit: 7,
            includeBounds: false,
            padding: 8,
            callback: value => fmtPrice(value, chartState.decimals),
          },
        },
      },
    },
    plugins: [plotPlugin],
  });

  showEmpty("");
  updateLegend();
  setView(view || defaultView(n));
  updateReadout();
}

/* ── Summary panels ───────────────────────────────────────────────────── */

function dirIcon(up) {
  return el("span", "dir " + (up ? "up" : "down"), up ? "▲" : "▼");
}

function renderTiles(candles, result, signals, hasTrend) {
  const n = candles.length;
  const last = candles[n - 1];
  const decimals = priceDecimals(last.close);

  if (hasTrend) {
    const up = result.trend[n - 1] === 1;
    let since = n - 1;
    while (since > 0 && result.trend[since - 1] === result.trend[n - 1] && Number.isFinite(result.st[since - 1])) since--;
    $("tileTrend").replaceChildren(dirIcon(up), up ? "Uptrend" : "Downtrend");
    $("tileTrendSub").textContent = `Since ${formatLocalDateTime(candles[since].date)}`;

    const st = result.st[n - 1];
    const gap = (last.close - st) / last.close * 100;
    $("tileSt").textContent = fmtPrice(st, decimals);
    $("tileStSub").textContent = `${Math.abs(gap).toFixed(2)}% ${gap >= 0 ? "below" : "above"} price`;
  } else {
    $("tileTrend").textContent = "—";
    $("tileTrendSub").textContent = "Not enough candles";
    $("tileSt").textContent = "—";
    $("tileStSub").textContent = " ";
  }

  const lastSignal = signals[signals.length - 1];
  if (lastSignal) {
    const buy = lastSignal.type === "BUY";
    $("tileLastSignal").replaceChildren(dirIcon(buy), `${buy ? "Buy" : "Sell"} ${fmtPrice(lastSignal.close, decimals)}`);
    $("tileLastSignalSub").textContent = formatLocalDateTime(lastSignal.date);
  } else {
    $("tileLastSignal").textContent = "None";
    $("tileLastSignalSub").textContent = "No confirmed signals in range";
  }

  const buys = signals.filter(s => s.type === "BUY").length;
  $("tileSignals").textContent = `${buys} buy · ${signals.length - buys} sell`;
  $("tileSignalsSub").textContent = `${n.toLocaleString()} candles · ${formatShortDay(candles[0].date)} – ${formatShortDay(last.date)}`;
}

function renderQuote(candles, symbol, interval, forming) {
  const last = candles[candles.length - 1];
  const first = candles[0];
  const chg = first.close ? (last.close - first.close) / first.close * 100 : 0;

  $("quoteSymbol").textContent = symbol;
  $("livePrice").textContent = fmtPrice(last.close, priceDecimals(last.close));
  $("chgBadge").className = "chg " + (chg >= 0 ? "up" : "down");
  $("chgBadge").textContent = `${chg >= 0 ? "▲" : "▼"} ${Math.abs(chg).toFixed(2)}%`;
  $("chgCaption").textContent = `since ${formatShortDay(first.date)}`;
  $("quoteMeta").textContent = `${INTERVAL_LABELS[interval] || interval} candles · last ${formatLocalDateTime(last.date)}${forming ? " (still forming)" : ""}`;
  document.title = `${symbol} ${$("livePrice").textContent} — OneView`;
}

function renderTable(signals, symbol, interval, decimals) {
  $("symbolBadge").textContent = `${symbol} · ${interval} · ${signals.length}`;
  const tbody = $("signalBody");

  if (!signals.length) {
    const cell = el("td", "empty", "No signals in this range");
    cell.colSpan = 6;
    const row = el("tr");
    row.append(cell);
    tbody.replaceChildren(row);
    return;
  }

  tbody.replaceChildren(...signals.slice().reverse().map((s, idx) => {
    const buy = s.type === "BUY";
    const tagCell = el("td");
    tagCell.append(el("span", "tag " + (buy ? "buy" : "sell"), buy ? "▲ Buy" : "▼ Sell"));
    const row = el("tr");
    row.append(
      el("td", "dim", signals.length - idx),
      el("td", null, formatLocalDateTime(s.date)),
      tagCell,
      el("td", "num", fmtPrice(s.close, decimals)),
      el("td", "num", fmtPrice(s.st, decimals)),
      el("td", "dim", formatLocalDateTime(s.flipDate)),
    );
    return row;
  }));
}

/* ── Data flow ────────────────────────────────────────────────────────── */

async function fetchData(symbol, interval) {
  const url = `${API_BASE}/api/ohlcv?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`;
  const res = await fetch(url);

  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body, e.g. a proxy error page */ }

  if (!res.ok) throw new Error(json?.error || `Server error (${res.status})`);
  if (!json || !Array.isArray(json.data)) throw new Error("Unexpected response from server");
  return json;
}

// Recomputes indicators from the candles already loaded and redraws everything.
function processLoaded() {
  const { symbol, interval } = lastMeta;
  const period = parseInt($("atrPeriod").value, 10) || 10;
  const mult = parseFloat($("multiplier").value) || 3.0;
  const useRMA = $("atrMethod").value === "rma";
  const rangeFilter = getRadio("range");

  const candles = applyRangeFilter(lastRawCandles, rangeFilter);
  if (!candles.length) {
    throw new Error("No candles left after filter. Try a wider range.");
  }

  // Indicators are computed on everything loaded and then cut down to the
  // chosen range, so a narrower range shows the same signals, not ones
  // recomputed from a cold start. The range is always the newest candles.
  const all = lastRawCandles;
  const offset = all.length - candles.length;
  const full = calcSuperTrend(all, period, mult, useRMA);
  const result = {
    up: full.up.slice(offset), dn: full.dn.slice(offset),
    trend: full.trend.slice(offset), st: full.st.slice(offset),
  };
  const signals = extractSignals(all, full, interval)
    .filter(s => s.i >= offset)
    .map(s => ({ ...s, i: s.i - offset, flipBar: Math.max(0, s.flipBar - offset) }));
  const fullSmc = calcSMC(all);
  const smcData = {
    structures: fullSmc.structures
      .filter(s => s.i >= offset)
      .map(s => ({ ...s, i: s.i - offset, fromI: Math.max(0, s.fromI - offset) })),
    orderBlocks: fullSmc.orderBlocks.map(ob => ({ ...ob, i: Math.max(0, ob.i - offset) })),
  };
  const hasTrend = Number.isFinite(result.st[result.st.length - 1]);
  const forming = isLastCandleForming(all, interval);

  lastCandles = candles;
  lastResult = result;
  lastSignals = signals;
  lastSmc = smcData;

  const viewKey = `${symbol}|${interval}|${rangeFilter}`;
  renderChart(candles, result, signals, smcData, viewKey === lastViewKey);
  lastViewKey = viewKey;

  renderQuote(candles, symbol, interval, forming);
  renderTiles(candles, result, signals, hasTrend);
  renderTable(signals, symbol, interval, priceDecimals(candles[candles.length - 1].close));
  renderPredefinedTickers();
  renderFavoriteTickers();

  if (hasTrend) {
    setStatus(`Updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`);
  } else {
    setStatus(`Only ${all.length} candles: SuperTrend needs more than the ATR period (${period}). Widen the range or lower the period.`, "error");
  }
}

async function fetchAndRun() {
  const symbol = $("symbolInput").value.trim().toUpperCase() || "BTC-USD";
  const interval = getRadio("interval");
  $("symbolInput").value = symbol;

  if (!SYMBOL_RE.test(symbol)) {
    setStatus(`"${symbol}" is not a valid ticker symbol. Try BTC-USD, AAPL or EURUSD=X.`, "error");
    return;
  }

  // Only the latest request may update the UI; slower earlier ones are dropped.
  const seq = ++fetchSeq;
  setLoading(true);
  setStatus(`Loading ${symbol}…`, "loading");

  try {
    const json = await fetchData(symbol, interval);
    if (seq !== fetchSeq) return;
    lastRawCandles = json.data;
    lastMeta = { symbol: json.symbol || symbol, interval: json.interval || interval };
    processLoaded();
    persistPreferences();
  } catch (err) {
    if (seq !== fetchSeq) return;
    setStatus(err.message, "error");
    if (!lastCandles) showEmpty(err.message);
  } finally {
    if (seq === fetchSeq) setLoading(false);
  }
}

function rerender() {
  if (!lastCandles || !lastResult || !lastSignals) return;
  renderChart(lastCandles, lastResult, lastSignals, lastSmc, true);
}

function recomputeFromRawIfAvailable() {
  persistPreferences();
  if (!lastRawCandles || !lastMeta) return;
  try {
    processLoaded();
  } catch (err) {
    setStatus(err.message, "error");
  }
}

function stopAutoRefresh() {
  clearInterval(countdownInterval);
  $("countdownText").textContent = "";
}

function toggleAutoRefresh() {
  stopAutoRefresh();

  if ($("autoRefresh").checked) {
    countdown = AUTO_REFRESH_SECS;
    $("countdownText").textContent = `${countdown}s`;
    countdownInterval = setInterval(() => {
      countdown -= 1;
      if (countdown <= 0) {
        countdown = AUTO_REFRESH_SECS;
        fetchAndRun();
      }
      $("countdownText").textContent = `${countdown}s`;
    }, 1000);
  }

  persistPreferences();
}

/* ── Theme ────────────────────────────────────────────────────────────── */

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function toggleTheme() {
  const current = document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  saveJSON(THEME_KEY, next);
  rerender();
}

/* ── Wiring ───────────────────────────────────────────────────────────── */

function onRadioChange(name, handler) {
  for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
    input.addEventListener("change", handler);
  }
}

function initEvents() {
  $("symbolForm").addEventListener("submit", (event) => {
    event.preventDefault();
    fetchAndRun();
  });
  $("refreshBtn").addEventListener("click", fetchAndRun);
  $("autoRefresh").addEventListener("change", toggleAutoRefresh);
  $("themeToggle").addEventListener("click", toggleTheme);
  darkQuery.addEventListener("change", rerender);

  onRadioChange("interval", () => {
    autoConfirmBars(getRadio("interval"));
    persistPreferences();
    fetchAndRun();
  });
  onRadioChange("range", recomputeFromRawIfAvailable);
  onRadioChange("chartType", () => {
    persistPreferences();
    if (myChart) myChart.draw();
  });

  $("favoriteForm").addEventListener("submit", (event) => {
    event.preventDefault();
    addFavorite($("favoriteInput").value);
    $("favoriteInput").value = "";
  });

  $("toggleSignalLogBtn").addEventListener("click", () => setSignalLogCollapsed(!isSignalLogCollapsed));
  $("viewLatestBtn").addEventListener("click", () => chartState && setView(defaultView(chartState.candles.length)));
  $("viewAllBtn").addEventListener("click", () => chartState && setView({ min: 0, max: chartState.candles.length - 1 }));

  const canvas = $("priceChart");
  canvas.addEventListener("dblclick", () => chartState && setView({ min: 0, max: chartState.candles.length - 1 }));
  canvas.addEventListener("blur", () => setHover(null));
  // Arrow keys step the crosshair one candle at a time.
  canvas.addEventListener("keydown", (event) => {
    if (!myChart || !chartState) return;
    if (event.key === "Escape") return setHover(null);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const [a, b] = visibleRange(myChart);
    const from = hoverIdx ?? b + 1;
    setHover(Math.max(a, Math.min(b, from + (event.key === "ArrowLeft" ? -1 : 1))));
  });

  for (const id of ["showSignals", "highlighting", "smcEnabled", "smcBosChoch", "smcOrderBlocks"]) {
    $(id).addEventListener("change", () => {
      persistPreferences();
      updateLegend();
      if (myChart) myChart.draw();
    });
  }

  for (const id of ["atrPeriod", "multiplier", "atrMethod", "confirmBars", "smcOBCount", "smcSwingLen"]) {
    $(id).addEventListener("change", recomputeFromRawIfAvailable);
  }
}

function init() {
  Chart.defaults.font.family = themeColors().font;
  setSignalLogCollapsed(loadSignalLogCollapsed());

  applyPreferences();
  initEvents();
  renderPredefinedTickers();
  renderFavoriteTickers();
  $("quoteSymbol").textContent = $("symbolInput").value.trim().toUpperCase() || "BTC-USD";

  if ($("autoRefresh").checked) toggleAutoRefresh();
  fetchAndRun();
}

document.addEventListener("DOMContentLoaded", init);
