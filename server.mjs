import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeAsset, getMissingExecutionFields } from "./bot/analysis.mjs";
import { fetchAssetSeries } from "./bot/feeds.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const DATA_DIR = join(ROOT, "data");
const STATE_FILE = join(DATA_DIR, "bot-state.json");
const RUNTIME_FILE = join(DATA_DIR, "runtime-config.json");
const DIST_DIR = join(ROOT, "dist");
const SCAN_INTERVAL_MS = 15 * 60 * 1000;
const ASSETS = ["BTCUSDT", "XAUUSD"];

loadDotEnv();

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const publicState = loadState();
let persistedRuntime = loadRuntimeConfig();
const PASSWORD = process.env.DASHBOARD_PASSWORD || "";
if (!PASSWORD && !["127.0.0.1", "localhost", "::1"].includes(HOST)) {
  console.error("DASHBOARD_PASSWORD sozlanmagan: server internetga parolsiz ochilmaydi.");
  process.exit(1);
}
let running = false;
let scanTimer = null;
let scanning = false;
let runtimeSettings = persistedRuntime?.settings || null;
let lastScanAt = null;
let lastScanError = null;
let runVersion = 0;

function loadDotEnv() {
  const envPath = join(ROOT, ".env");
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function defaultPersistentState() {
  return { history: [], latest: {}, lastSignalKeys: {} };
}

function loadState() {
  try {
    const saved = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    return {
      ...defaultPersistentState(),
      history: Array.isArray(saved.history) ? saved.history.slice(0, 60) : [],
      latest: saved.latest && typeof saved.latest === "object" ? saved.latest : {},
      lastSignalKeys: saved.lastSignalKeys && typeof saved.lastSignalKeys === "object" ? saved.lastSignalKeys : {},
    };
  } catch {
    return defaultPersistentState();
  }
}

function loadRuntimeConfig() {
  try {
    const saved = JSON.parse(readFileSync(RUNTIME_FILE, "utf8"));
    const settings = normalizeSettings(saved.settings);
    if (validateAccountSettings(settings).length) return null;
    return { settings, enabled: saved.enabled === true };
  } catch {
    return null;
  }
}

function persistRuntimeConfig(settings, enabled) {
  if (!settings) return;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const temporary = `${RUNTIME_FILE}.tmp`;
    const payload = { settings, enabled: Boolean(enabled) };
    writeFileSync(temporary, JSON.stringify(payload, null, 2), "utf8");
    renameSync(temporary, RUNTIME_FILE);
    persistedRuntime = payload;
  } catch (error) {
    console.error("Bot sozlamalarini saqlash imkonsiz:", error instanceof Error ? error.message : "xato");
  }
}

function persistState() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const temporary = `${STATE_FILE}.tmp`;
    writeFileSync(temporary, JSON.stringify(publicState, null, 2), "utf8");
    renameSync(temporary, STATE_FILE);
  } catch (error) {
    console.error("Bot holatini saqlash imkonsiz:", error instanceof Error ? error.message : "xato");
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeSettings(input) {
  if (!input || typeof input !== "object") return null;
  const assets = {};
  for (const asset of ASSETS) {
    const raw = input.assets?.[asset] || {};
    assets[asset] = {
      enabled: raw.enabled === true,
      brokerName: typeof raw.brokerName === "string" ? raw.brokerName.trim() : "",
      instrumentType: typeof raw.instrumentType === "string" ? raw.instrumentType.trim() : "",
      tickSize: numberOrNull(raw.tickSize),
      roundTripCostPerUnit: numberOrNull(raw.roundTripCostPerUnit),
      contractUnitsPerLot: numberOrNull(raw.contractUnitsPerLot),
      lotStep: numberOrNull(raw.lotStep),
      minLot: numberOrNull(raw.minLot),
      maxLot: numberOrNull(raw.maxLot),
      quoteToAccountRate: numberOrNull(raw.quoteToAccountRate),
    };
  }

  return {
    balanceUsd: numberOrNull(input.balanceUsd),
    riskPercent: numberOrNull(input.riskPercent),
    assets,
  };
}

function validateAccountSettings(settings) {
  const errors = [];
  if (!settings) return ["Depozit va risk sozlamalari yuborilmadi."];
  if (settings.balanceUsd === null || settings.balanceUsd < 20 || settings.balanceUsd > 1000) {
    errors.push("Depozit USD hisobida $20-$1,000 oralig'ida bo'lishi kerak.");
  }
  if (settings.riskPercent === null || settings.riskPercent <= 0 || settings.riskPercent > 1) {
    errors.push("Risk har bir signal uchun 0 dan yuqori va 1% dan oshmasligi kerak.");
  }
  if (!ASSETS.some((asset) => settings.assets[asset].enabled)) errors.push("Kamida bitta aktiv yoqilishi kerak.");
  return errors;
}

function configWarnings(settings = runtimeSettings) {
  const warnings = [];
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) warnings.push("Telegram bot tokeni yoki chat ID .env faylida yo'q.");
  if (settings?.assets?.XAUUSD?.enabled && !process.env.TWELVE_DATA_API_KEY) warnings.push("XAU/USD uchun TWELVE_DATA_API_KEY .env faylida yo'q.");
  for (const asset of ASSETS) {
    const spec = settings?.assets?.[asset];
    if (!spec?.enabled) continue;
    const missing = getMissingExecutionFields(spec);
    if (missing.length) warnings.push(`${asset} BUY/SELL yubormaydi: broker maydonlari yetishmaydi (${missing.join(", ")}).`);
  }
  return warnings;
}

function statusPayload() {
  return {
    available: true,
    running,
    serverTime: new Date().toISOString(),
    timezone: "UTC",
    schedule: "Dushanba-Juma, UTC; 15 daqiqada bir tekshiruv",
    scanIntervalMinutes: 15,
    lastScanAt,
    lastScanError,
    environment: {
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
      goldFeedConfigured: Boolean(process.env.TWELVE_DATA_API_KEY),
      btcFeed: "Binance Spot public API",
      goldFeed: "Twelve Data XAU/USD",
    },
    runtime: runtimeSettings ? {
      balanceUsd: runtimeSettings.balanceUsd,
      riskPercent: runtimeSettings.riskPercent,
      enabledAssets: ASSETS.filter((asset) => runtimeSettings.assets[asset].enabled),
    } : null,
    warnings: configWarnings(),
    latest: publicState.latest,
    history: publicState.history,
  };
}

async function telegramCall(method, body = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN .env faylida sozlanmagan.");

  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new Error("Telegram API bilan aloqa o'rnatilmadi yoki vaqt tugadi.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Telegram API yaroqli javob bermadi.");
  }
  if (!response.ok || !result.ok) throw new Error(String(result.description || `Telegram HTTP ${response.status} xatosi.`).slice(0, 180));
  return result.result;
}

function priceText(value, tickSize) {
  const decimals = Math.max(0, String(tickSize).split(".")[1]?.length || 0);
  return Number(value).toFixed(Math.min(decimals, 8));
}

function telegramSignalText(result, settings) {
  const spec = settings.assets[result.asset];
  const levels = result.levels;
  const rr = result.rr;
  const tpLine = (name, value, index) => value === null
    ? `${name}: N/A`
    : `${name}: ${priceText(value, spec.tickSize)} | R:R yalpi ${rr[index]?.gross?.toFixed(2) ?? "N/A"}, sof ${rr[index]?.net?.toFixed(2) ?? "N/A"}`;
  const at = new Date(result.lastCandleAt).toISOString().replace("T", " ").replace(".000Z", " UTC");

  return [
    `MEZON | TA'LIMIY ${result.decision} | ${result.label}`,
    `Sifat: ${result.quality} (yutuq ehtimoli emas) | Ma'lumot: ${result.dataQuality}`,
    `Manba: ${result.source} | M15 oxirgi yopilgan close: ${priceText(result.lastClose, spec.tickSize)} | ${at}`,
    `Broker/instrument: ${spec.brokerName} / ${spec.instrumentType}`,
    `Entry: ${priceText(levels.entry, spec.tickSize)}`,
    `SL: ${priceText(levels.sl, spec.tickSize)} | Strukturaviy M15 swing`,
    tpLine("TP1", levels.tp1, 0),
    tpLine("TP2", levels.tp2, 1),
    tpLine("TP3", levels.tp3, 2),
    `Hajm: ${result.positionSize.lots} lot (${result.positionSize.underlyingUnits} underlying birlik)`,
    `Risk budjeti: $${result.positionSize.riskBudget.toFixed(2)}; stop xarajati bilan taxminiy risk: $${result.positionSize.riskAtStop.toFixed(2)} (${settings.riskPercent}%)`,
    `Mustaqil dalillar: ${result.evidence.join(" | ")}`,
    `Bekor bo'lishi: ${result.invalidation}`,
    `Alternativ: ${result.alternative}`,
    "Agar bozor narxi Entry darajasidan o'tib ketgan bo'lsa, quvmang; yangi yopilgan triggerni kuting.",
    "Ochiq broker pozitsiyalari va umumiy portfel korrelyatsiyasi tekshirilmagan.",
    "Fundamental yangiliklar: tasdiqlanmagan; avtomatik news feed ulanmagan.",
    "Savdo sessiyasi: aniqlanmadi; broker jadvali ulanmagan.",
    "Buyurtma ijrosi yo'q. Ta'limiy tahlil; foyda kafolatlanmaydi, kapital yo'qolishi mumkin.",
  ].join("\n");
}

function addHistory(result) {
  const row = {
    id: `${result.asset}-${result.decision}-${result.lastCandleAt || result.checkedAt}`,
    asset: result.asset,
    label: result.label,
    decision: result.decision,
    quality: result.quality,
    dataQuality: result.dataQuality,
    checkedAt: result.checkedAt,
    lastCandleAt: result.lastCandleAt,
    lastClose: result.lastClose,
    levels: result.levels,
    reasons: result.reasons,
    notification: result.notification || null,
  };
  const duplicate = publicState.history.some((previous) => previous.id === row.id && previous.notification === row.notification);
  if (duplicate) return;
  publicState.history.unshift(row);
  publicState.history = publicState.history.slice(0, 60);
}

function failedAnalysis(asset, message) {
  const isGold = asset === "XAUUSD";
  return {
    asset,
    label: isGold ? "XAU/USD" : "BTC/USDT",
    source: isGold ? "Twelve Data XAU/USD" : "Binance Spot BTCUSDT",
    checkedAt: new Date().toISOString(),
    decision: "NO TRADE",
    dataQuality: "Qisman",
    quality: "Baholab bo'lmaydi",
    lastClose: null,
    lastCandleAt: null,
    timeframes: {},
    indicators: null,
    levels: { entry: null, sl: null, tp1: null, tp2: null, tp3: null },
    rr: [],
    positionSize: null,
    reasons: [message],
    evidence: [],
    alternative: "Manba tiklanmaguncha savdo ssenariysi berilmaydi.",
    invalidation: "N/A - yetarli yopilgan OHLCV yo'q.",
  };
}

function isWeekdayUtc(timestamp) {
  const day = new Date(timestamp).getUTCDay();
  return day >= 1 && day <= 5;
}

async function scanAsset(asset, settings) {
  const labels = { BTCUSDT: "BTC/USDT", XAUUSD: "XAU/USD" };
  try {
    const { series, source } = await fetchAssetSeries(asset, {
      twelveDataApiKey: process.env.TWELVE_DATA_API_KEY,
      now: Date.now(),
    });
    return analyzeAsset({
      asset,
      label: labels[asset],
      source,
      series,
      execution: settings.assets[asset],
      account: { balanceUsd: settings.balanceUsd, riskPercent: settings.riskPercent },
      now: Date.now(),
    });
  } catch (error) {
    const partial = error instanceof Error ? error.message : "Ma'lumot manbasi xato berdi.";
    return failedAnalysis(asset, partial.slice(0, 260));
  }
}

async function scanOnce() {
  if (!running || scanning || !runtimeSettings) return;
  scanning = true;
  const activeVersion = runVersion;
  const scanSettings = runtimeSettings;
  lastScanAt = new Date().toISOString();
  lastScanError = null;

  try {
    const activeAssets = ASSETS.filter((asset) => scanSettings.assets[asset].enabled);
    if (!isWeekdayUtc(Date.now())) {
      for (const asset of activeAssets) {
        const result = failedAnalysis(asset, "Hafta oxiri: 24/5 jadval bo'yicha skan to'xtatilgan.");
        result.decision = "WAIT";
        result.dataQuality = "Qisman";
        publicState.latest[asset] = result;
        addHistory(result);
      }
      persistState();
      return;
    }

    const results = await Promise.all(activeAssets.map((asset) => scanAsset(asset, scanSettings)));
    if (!running || activeVersion !== runVersion) return;
    for (const result of results) {
      if (!running || activeVersion !== runVersion) break;
      if (result.decision === "BUY" || result.decision === "SELL") {
        const signalKey = `${result.decision}:${result.lastCandleAt}`;
        if (publicState.lastSignalKeys[result.asset] !== signalKey) {
          try {
            await telegramCall("sendMessage", {
              chat_id: process.env.TELEGRAM_CHAT_ID,
              text: telegramSignalText(result, scanSettings),
              disable_notification: false,
            });
            publicState.lastSignalKeys[result.asset] = signalKey;
            result.notification = "Telegramga yuborildi";
          } catch (error) {
            result.notification = error instanceof Error ? `Yuborilmadi: ${error.message}` : "Telegramga yuborilmadi.";
          }
        } else {
          result.notification = "Ushbu M15 trigger avval yuborilgan; takrorlanmadi.";
        }
      }
      publicState.latest[result.asset] = result;
      addHistory(result);
    }
    persistState();
  } catch (error) {
    lastScanError = error instanceof Error ? error.message : "Skaner xatosi.";
  } finally {
    scanning = false;
  }
}

function startScanner(settings) {
  runtimeSettings = settings;
  if (running) {
    runVersion += 1;
    return;
  }
  running = true;
  runVersion += 1;
  scanTimer = setInterval(() => void scanOnce(), SCAN_INTERVAL_MS);
  void scanOnce();
}

function stopScanner() {
  running = false;
  runVersion += 1;
  if (scanTimer) clearInterval(scanTimer);
  scanTimer = null;
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(payload));
}

function setCors(request, response) {
  const origin = request.headers.origin;
  const allowedOrigins = new Set([
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
  ]);
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader("access-control-allow-origin", origin);
    response.setHeader("vary", "Origin");
  }
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "content-type");
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("So'rov hajmi 64 KB dan katta.");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("JSON so'rovi noto'g'ri formatda.");
  }
}

async function handleApi(request, response, pathname) {
  if (pathname === "/api/status" && request.method === "GET") {
    sendJson(response, 200, statusPayload());
    return;
  }

  if (pathname === "/api/settings" && request.method === "POST") {
    const body = await readJson(request);
    const settings = normalizeSettings(body);
    const errors = validateAccountSettings(settings);
    if (errors.length) {
      sendJson(response, 400, { ok: false, error: errors.join(" ") });
      return;
    }
    runtimeSettings = settings;
    if (running) runVersion += 1;
    persistRuntimeConfig(settings, running);
    sendJson(response, 200, { ok: true, warnings: configWarnings(settings) });
    return;
  }

  if (pathname === "/api/start" && request.method === "POST") {
    const body = await readJson(request);
    const settings = normalizeSettings(body);
    const errors = validateAccountSettings(settings);
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) errors.push("Telegram token va chat ID ni .env faylida sozlang.");
    if (settings?.assets?.XAUUSD?.enabled && !process.env.TWELVE_DATA_API_KEY) errors.push("XAU/USD yoqilgan: TWELVE_DATA_API_KEY ni .env faylida sozlang.");
    if (errors.length) {
      sendJson(response, 400, { ok: false, error: errors.join(" "), warnings: configWarnings(settings) });
      return;
    }
    try {
      await telegramCall("getMe");
    } catch (error) {
      sendJson(response, 400, { ok: false, error: `Telegram token tekshiruvi o'tmadi: ${error.message}` });
      return;
    }
    startScanner(settings);
    persistRuntimeConfig(settings, true);
    sendJson(response, 200, { ok: true, running: true, warnings: configWarnings(settings) });
    return;
  }

  if (pathname === "/api/stop" && request.method === "POST") {
    stopScanner();
    persistRuntimeConfig(runtimeSettings, false);
    sendJson(response, 200, { ok: true, running: false });
    return;
  }

  if (pathname === "/api/test-telegram" && request.method === "POST") {
    if (!process.env.TELEGRAM_CHAT_ID) {
      sendJson(response, 400, { ok: false, error: "TELEGRAM_CHAT_ID .env faylida sozlanmagan." });
      return;
    }
    try {
      await telegramCall("sendMessage", {
        chat_id: process.env.TELEGRAM_CHAT_ID,
        text: "MEZON: Telegram ulanish testi. Bu savdo signali emas; buyurtma ijrosi yo'q.",
        disable_notification: true,
      });
      sendJson(response, 200, { ok: true, message: "Test xabari Telegramga yuborildi." });
    } catch (error) {
      sendJson(response, 502, { ok: false, error: error instanceof Error ? error.message : "Telegram xatosi." });
    }
    return;
  }

  sendJson(response, 404, { ok: false, error: "API yo'li topilmadi." });
}

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function serveStatic(request, response, pathname) {
  if (!existsSync(DIST_DIR)) {
    sendJson(response, 404, { ok: false, error: "Frontend build topilmadi. npm run build buyrug'ini bajaring." });
    return;
  }

  const requested = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const filePath = resolve(DIST_DIR, `.${requested}`);
  if (!filePath.startsWith(`${resolve(DIST_DIR)}${sep}`) && filePath !== join(DIST_DIR, "index.html")) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  const target = existsSync(filePath) ? filePath : join(DIST_DIR, "index.html");
  if (!existsSync(target)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  response.writeHead(200, { "content-type": MIME_TYPES[extname(target)] || "application/octet-stream" });
  response.end(request.method === "HEAD" ? undefined : readFileSync(target));
}

// Login istalgan bo'lishi mumkin, faqat parol tekshiriladi.
function isAuthorized(request) {
  if (!PASSWORD) return true;
  const [scheme, encoded] = (request.headers.authorization || "").split(" ");
  if (scheme !== "Basic" || !encoded) return false;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const given = decoded.slice(decoded.indexOf(":") + 1);
  const hash = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(given), hash(PASSWORD));
}

const server = createServer(async (request, response) => {
  setCors(request, response);
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (!isAuthorized(request)) {
    response.writeHead(401, { "www-authenticate": 'Basic realm="MEZON", charset="UTF-8"' });
    response.end("Parol kerak");
    return;
  }

  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url.pathname);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { ok: false, error: "Faqat GET so'rovi qabul qilinadi." });
      return;
    }
    serveStatic(request, response, url.pathname);
  } catch (error) {
    sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : "Server xatosi." });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MEZON API ${HOST}:${PORT} manzilida ishga tushdi.`);
  console.log("Tokenlar brauzerga uzatilmaydi; xizmat standart holatda faqat localhost uchun ochiq.");
  if (process.env.AUTO_START === "true" && persistedRuntime?.enabled && runtimeSettings) {
    const missing = [];
    if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) missing.push("Telegram token/chat ID");
    if (runtimeSettings.assets.XAUUSD.enabled && !process.env.TWELVE_DATA_API_KEY) missing.push("Twelve Data API key");
    if (missing.length) {
      console.error(`Auto-start bekor qilindi: ${missing.join(", ")} sozlanmagan.`);
    } else {
      void telegramCall("getMe").then(() => {
        startScanner(runtimeSettings);
        console.log("Saqlangan sozlama bilan 24/5 skaner avtomatik yoqildi.");
      }).catch((error) => console.error("Auto-start bajarilmadi:", error instanceof Error ? error.message : "Telegram tekshiruvi xatosi."));
    }
  }
});

function shutdown() {
  stopScanner();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);