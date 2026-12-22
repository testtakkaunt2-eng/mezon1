const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TIMEFRAMES = {
  D1: { intervalMs: DAY, binance: "1d", twelveData: "1day" },
  H4: { intervalMs: 4 * HOUR, binance: "4h", twelveData: "4h" },
  H1: { intervalMs: HOUR, binance: "1h", twelveData: "1h" },
  M15: { intervalMs: 15 * MINUTE, binance: "15m", twelveData: "15min" },
};

function number(value, field) {
  const result = Number(value);
  if (!Number.isFinite(result)) throw new Error(`Bozor manbasidagi ${field} son emas.`);
  return result;
}

function parseZonedDateTime(value, timeZone) {
  const normalized = String(value).replace(" ", "T");
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    const timestamp = Date.parse(normalized);
    if (Number.isFinite(timestamp)) return timestamp;
  }

  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) throw new Error("Twelve Data vaqt formati tanilmadi.");

  const parts = match.slice(1).map((part) => part === undefined ? 0 : Number(part));
  const [year, month, day, hour = 0, minute = 0, second = 0] = parts;
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const formatted = Object.fromEntries(formatter.formatToParts(new Date(target)).map((part) => [part.type, part.value]));
  const represented = Date.UTC(
    Number(formatted.year),
    Number(formatted.month) - 1,
    Number(formatted.day),
    Number(formatted.hour),
    Number(formatted.minute),
    Number(formatted.second),
  );
  return target - (represented - target);
}

function nextLocalDay(timestamp, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
  const next = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1, Number(parts.hour), Number(parts.minute), Number(parts.second)));
  const localDateTime = [
    String(next.getUTCFullYear()).padStart(4, "0"),
    String(next.getUTCMonth() + 1).padStart(2, "0"),
    String(next.getUTCDate()).padStart(2, "0"),
  ].join("-") + `T${String(next.getUTCHours()).padStart(2, "0")}:${String(next.getUTCMinutes()).padStart(2, "0")}:${String(next.getUTCSeconds()).padStart(2, "0")}`;
  return parseZonedDateTime(localDateTime, timeZone);
}

async function requestJson(url, label) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new Error(`${label} manbasiga ulanish muvaffaqiyatsiz yoki vaqt tugadi.`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${label} manbasi yaroqli JSON qaytarmadi.`);
  }
  if (!response.ok) throw new Error(`${label} HTTP ${response.status} xatosi qaytardi.`);
  return payload;
}

async function fetchBinance(timeframe, now) {
  const definition = TIMEFRAMES[timeframe];
  const url = new URL("https://api.binance.com/api/v3/klines");
  url.searchParams.set("symbol", "BTCUSDT");
  url.searchParams.set("interval", definition.binance);
  url.searchParams.set("limit", "300");

  const rows = await requestJson(url, "Binance Spot");
  if (!Array.isArray(rows)) throw new Error("Binance shamlar ro'yxatini qaytarmadi.");

  const bars = rows.map((row) => ({
    timestamp: number(row[0], "open time"),
    closeTime: number(row[6], "close time") + 1,
    open: number(row[1], "open"),
    high: number(row[2], "high"),
    low: number(row[3], "low"),
    close: number(row[4], "close"),
    volume: number(row[5], "volume"),
  })).filter((bar) => bar.closeTime <= now).sort((a, b) => a.timestamp - b.timestamp);

  return { bars, intervalMs: definition.intervalMs, volumeType: "Real Binance Spot savdo hajmi" };
}

async function fetchTwelveData(timeframe, apiKey, now) {
  const definition = TIMEFRAMES[timeframe];
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", "XAU/USD");
  url.searchParams.set("interval", definition.twelveData);
  url.searchParams.set("outputsize", "300");
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("apikey", apiKey);

  const payload = await requestJson(url, "Twelve Data");
  if (payload.status !== "ok" || !Array.isArray(payload.values)) {
    throw new Error(`Twelve Data ma'lumot bermadi: ${String(payload.message || payload.code || "javob yaroqsiz").slice(0, 140)}.`);
  }

  const exchangeTimezone = payload.meta?.exchange_timezone;
  if (!exchangeTimezone && timeframe === "D1") throw new Error("Twelve Data D1 uchun exchange_timezone bermadi.");
  const timeZone = timeframe === "D1" ? exchangeTimezone : "UTC";
  const bars = payload.values.map((row) => {
    const timestamp = parseZonedDateTime(row.datetime, timeZone);
    return {
      timestamp,
      closeTime: timeframe === "D1" ? nextLocalDay(timestamp, timeZone) : timestamp + definition.intervalMs,
      open: number(row.open, "open"),
      high: number(row.high, "high"),
      low: number(row.low, "low"),
      close: number(row.close, "close"),
      volume: row.volume === undefined || row.volume === null ? null : Number(row.volume),
    };
  }).sort((a, b) => a.timestamp - b.timestamp).filter((bar) => bar.closeTime <= now);

  return {
    bars,
    intervalMs: definition.intervalMs,
    volumeType: "Twelve Data hajmi tekshirilmagan; signalga qo'shilmaydi",
    exchangeTimezone: exchangeTimezone || "UTC (intraday so'rov parametri)",
  };
}

export async function fetchAssetSeries(asset, { twelveDataApiKey, now = Date.now() }) {
  const timeframes = Object.keys(TIMEFRAMES);
  const requests = timeframes.map(async (timeframe) => {
    const result = asset === "BTCUSDT"
      ? await fetchBinance(timeframe, now)
      : await fetchTwelveData(timeframe, twelveDataApiKey, now);
    return [timeframe, result];
  });
  const results = await Promise.allSettled(requests);
  const series = {};
  const errors = [];

  results.forEach((result, index) => {
    const timeframe = timeframes[index];
    if (result.status === "fulfilled") series[timeframe] = result.value[1];
    else errors.push(`${timeframe}: ${result.reason instanceof Error ? result.reason.message : "manba xatosi"}`);
  });

  if (errors.length) {
    const error = new Error(errors.join(" "));
    error.partialSeries = series;
    throw error;
  }

  return {
    series,
    source: asset === "BTCUSDT" ? "Binance Spot BTCUSDT" : "Twelve Data XAU/USD",
  };
}