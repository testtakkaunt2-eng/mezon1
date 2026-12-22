import { useEffect, useState, type ReactNode } from "react";

type Page = "overview" | "signals" | "settings";
type AssetKey = "BTCUSDT" | "XAUUSD";
type Decision = "BUY" | "SELL" | "WAIT" | "NO TRADE";

type AssetSettings = {
  enabled: boolean;
  brokerName: string;
  instrumentType: string;
  tickSize: string;
  roundTripCostPerUnit: string;
  contractUnitsPerLot: string;
  lotStep: string;
  minLot: string;
  maxLot: string;
  quoteToAccountRate: string;
};

type BotSettings = {
  balanceUsd: string;
  riskPercent: string;
  assets: Record<AssetKey, AssetSettings>;
};

type Analysis = {
  asset: AssetKey;
  label: string;
  source: string;
  checkedAt?: string;
  decision: Decision;
  dataQuality: string;
  quality: string;
  lastClose: number | null;
  lastCandleAt: string | null;
  levels?: { entry: number | null; sl: number | null; tp1: number | null; tp2: number | null; tp3: number | null };
  rr?: Array<{ price: number; gross: number | null; net: number | null; source: string }>;
  positionSize?: { lots: number; underlyingUnits: number; riskBudget: number; riskAtStop: number } | null;
  reasons?: string[];
  evidence?: string[];
  alternative?: string;
  invalidation?: string;
  notification?: string;
  timeframes?: Record<string, {
    bias?: string;
    close?: number;
    closeTime?: string;
    swingHigh?: number | null;
    swingLow?: number | null;
    break?: { direction: string; type: string; level: number; timestamp: number } | null;
  }>;
  indicators?: { ema20: number | null; ema50: number | null; ema200: number | null; rsi14: number | null; atr14: number | null } | null;
  premiumDiscount?: { high: number; low: number; eq: number; zone: string } | null;
  location?: { side?: string; price?: number; reason?: string; nearbySwing?: boolean; inFvg?: boolean } | null;
  trigger?: { confirmed: boolean; type: string; level: number; close: number; closedAt: string } | null;
  liquidity?: {
    tolerance?: string;
    sweep?: { direction: string; level: number; timestamp: number } | null;
    eqh?: Array<{ price: number; tolerance: number }>;
    eql?: Array<{ price: number; tolerance: number }>;
  } | null;
  fvg?: Record<string, { direction: string; low: number; high: number; state: string; timestamp: number } | null>;
  volumeType?: string;
};

type HistoryRow = {
  id: string;
  asset: AssetKey;
  label: string;
  decision: Decision;
  quality: string;
  dataQuality: string;
  checkedAt: string;
  lastCandleAt: string | null;
  lastClose: number | null;
  levels?: Analysis["levels"];
  reasons?: string[];
  notification?: string | null;
};

type BotStatus = {
  available: boolean;
  running: boolean;
  serverTime: string;
  timezone: string;
  schedule: string;
  scanIntervalMinutes: number;
  lastScanAt: string | null;
  lastScanError: string | null;
  environment: {
    telegramConfigured: boolean;
    goldFeedConfigured: boolean;
    btcFeed: string;
    goldFeed: string;
  };
  runtime: { balanceUsd: number; riskPercent: number; enabledAssets: AssetKey[] } | null;
  warnings: string[];
  latest: Partial<Record<AssetKey, Analysis>>;
  history: HistoryRow[];
};

const STORAGE_KEY = "mezon-bot-settings-v1";
const API_BASE = ["5173", "5174", "4173"].includes(window.location.port) ? "http://127.0.0.1:8787" : "";

function emptyAssetSettings(asset: AssetKey): AssetSettings {
  return {
    enabled: true,
    brokerName: "",
    instrumentType: "",
    tickSize: "",
    roundTripCostPerUnit: "",
    contractUnitsPerLot: "",
    lotStep: "",
    minLot: "",
    maxLot: "",
    quoteToAccountRate: asset === "XAUUSD" ? "1" : "",
  };
}

function defaultSettings(): BotSettings {
  return {
    balanceUsd: "",
    riskPercent: "0.5",
    assets: {
      BTCUSDT: emptyAssetSettings("BTCUSDT"),
      XAUUSD: emptyAssetSettings("XAUUSD"),
    },
  };
}

function loadSettings(): BotSettings {
  const defaults = defaultSettings();
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as Partial<BotSettings> | null;
    if (!stored) return defaults;
    return {
      ...defaults,
      ...stored,
      assets: {
        BTCUSDT: { ...defaults.assets.BTCUSDT, ...stored.assets?.BTCUSDT },
        XAUUSD: { ...defaults.assets.XAUUSD, ...stored.assets?.XAUUSD },
      },
    };
  } catch {
    return defaults;
  }
}

function formatPrice(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(value);
}

function formatDate(value: string | null | undefined, timeZone = "Asia/Tashkent") {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("uz-UZ", {
    timeZone,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function decisionLabel(decision?: Decision) {
  if (!decision) return "Ma'lumot yo'q";
  return decision;
}

function getClientErrors(settings: BotSettings) {
  const errors: string[] = [];
  const balance = Number(settings.balanceUsd);
  const risk = Number(settings.riskPercent);
  if (!settings.balanceUsd || !Number.isFinite(balance) || balance < 20 || balance > 1000) {
    errors.push("Depozitni $20 dan $1,000 gacha kiriting.");
  }
  if (!settings.riskPercent || !Number.isFinite(risk) || risk <= 0 || risk > 1) {
    errors.push("Har bir signal riski 1% dan oshmasligi kerak.");
  }
  if (!settings.assets.BTCUSDT.enabled && !settings.assets.XAUUSD.enabled) {
    errors.push("Kamida bitta aktivni yoqing.");
  }
  return errors;
}

async function apiRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Server ${response.status} xatosini qaytardi.`);
  return payload as T;
}

function Icon({ name }: { name: "overview" | "signals" | "settings" | "arrow" | "check" | "shield" | "pulse" | "external" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const paths: Record<string, ReactNode> = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    signals: <><path d="M3 17.5 8.2 12l3.6 3.5L20.5 6" /><path d="M15.5 6h5v5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.6a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.6-1.4-2.4 1.4-1.1a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.6a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.6 1.4 2.4-1.4 1.1a8 8 0 0 1 0 2Z" transform="translate(-1 -1)" /></>,
    arrow: <><path d="M4 12h15" /><path d="m13 6 6 6-6 6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    shield: <><path d="M12 3 20 6v5c0 5-3.4 8.2-8 10-4.6-1.8-8-5-8-10V6l8-3Z" /><path d="m8.5 12 2.2 2.2 4.8-4.8" /></>,
    pulse: <><path d="M3 12h4l2.3-6 4.4 12 2.2-6H21" /></>,
    external: <><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6" /></>,
  };

  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" {...common}>{paths[name]}</svg>;
}

function QualityTag({ value, stale = false }: { value?: string; stale?: boolean }) {
  const className = stale ? "quality-tag quality-stale" : value === "Yetarli" ? "quality-tag quality-good" : value === "Qisman" ? "quality-tag quality-warn" : "quality-tag quality-muted";
  return <span className={className}>{stale ? "Eskirgan" : value || "Ulanmagan"}</span>;
}

function DecisionTag({ value, stale = false }: { value?: Decision; stale?: boolean }) {
  const tone = stale ? "decision-stale" : value === "BUY" ? "decision-buy" : value === "SELL" ? "decision-sell" : value === "WAIT" ? "decision-wait" : "decision-idle";
  return <span className={`decision-tag ${tone}`}>{stale ? "ESKIRGAN NATIJA" : decisionLabel(value)}</span>;
}

function NumericField({
  label,
  value,
  onChange,
  hint,
  min,
  max,
  step = "any",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  min?: number;
  max?: number;
  step?: number | string;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input type="number" min={min} max={max} step={step} value={value} onChange={(event) => onChange(event.target.value)} />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

function TextField({ label, value, onChange, hint }: { label: string; value: string; onChange: (value: string) => void; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input type="text" value={value} onChange={(event) => onChange(event.target.value)} />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

function SelectField({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: string[] }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Tanlang</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}

function MarketRow({ asset, analysis, enabled, isRunning }: { asset: AssetKey; analysis?: Analysis; enabled: boolean; isRunning: boolean }) {
  const isGold = asset === "XAUUSD";
  const title = isGold ? "XAU / USD" : "BTC / USDT";
  const symbol = isGold ? "XAUUSD" : "BTCUSDT";
  const resultTime = analysis?.checkedAt ? new Date(analysis.checkedAt).getTime() : 0;
  const stale = Boolean(analysis && (!isRunning || !resultTime || Date.now() - resultTime > 30 * 60_000));
  return (
    <div className={`market-entry ${!enabled ? "market-disabled" : ""}`}>
      <div className="market-row">
        <div className="market-instrument">
          <div className={`asset-symbol ${isGold ? "gold-symbol" : "btc-symbol"}`}>{isGold ? "Au" : "B"}</div>
          <div>
            <strong>{title}</strong>
            <span>{symbol} <i /> {isGold ? "Twelve Data" : "Binance Spot"}</span>
          </div>
        </div>
        <div className="market-price">
          <span>Oxirgi yopilgan M15 close</span>
          <strong>{analysis?.lastClose == null ? "-" : formatPrice(analysis.lastClose)}</strong>
          <small>{analysis?.lastCandleAt ? `${formatDate(analysis.lastCandleAt)} Toshkent` : enabled ? "Narx oqimi ulanmagan" : "Kuzatuv o'chirilgan"}</small>
        </div>
        <div className="market-result">
          <div className="result-head">
            <DecisionTag value={analysis?.decision} stale={stale} />
            <QualityTag value={analysis?.dataQuality} stale={stale} />
          </div>
          <span className="market-reason">{analysis?.reasons?.[0] ? `${stale ? "O'tgan tekshiruv: " : ""}${analysis.reasons[0]}` : (enabled ? "Yopilgan OHLCV kutilmoqda." : "Bu aktiv skanerlanmaydi.")}</span>
        </div>
      </div>
      {analysis && <AnalysisDetails analysis={analysis} stale={stale} />}
    </div>
  );
}

function AnalysisDetails({ analysis, stale }: { analysis: Analysis; stale: boolean }) {
  const frames = ["D1", "H4", "H1", "M15"];
  const isSignal = !stale && (analysis.decision === "BUY" || analysis.decision === "SELL");
  const range = analysis.premiumDiscount;
  return (
    <details className="analysis-disclosure">
      <summary><span>{stale ? "O'tgan tahlil tafsilotlari" : "Ko'p timeframe tahlili"}</span><span>{analysis.source} / {formatDate(analysis.checkedAt)}</span><b>+</b></summary>
      <div className="analysis-detail-body">
        {stale && <div className="detail-stale-note">Bu oldingi skan natijasi. Yangi tekshiruvsiz uning Entry/SL/TP darajalari joriy signal emas.</div>}
        <div className="detail-source-line"><span>FAKT</span> Oxirgi yopilgan M15 close {formatPrice(analysis.lastClose)} / {formatDate(analysis.lastCandleAt)} Toshkent / {analysis.source}. <span>TAHLILIY XULOSA</span> Bias faqat tasdiqlangan swinglar ketma-ketligidan olinadi.</div>
        <div className="detail-timeframes">
          {frames.map((timeframe) => {
            const data = analysis.timeframes?.[timeframe];
            return (
              <div className="detail-timeframe" key={timeframe}>
                <span>{timeframe}</span>
                <strong className={data?.bias === "bullish" ? "bias-bull" : data?.bias === "bearish" ? "bias-bear" : "bias-flat"}>{data?.bias || "berilmagan"}</strong>
                <b>{formatPrice(data?.close)}</b>
                <small>{data?.closeTime ? formatDate(data.closeTime) : "-"}</small>
              </div>
            );
          })}
        </div>

        <div className="detail-data-grid">
          <div className="detail-block">
            <span className="detail-label">MARKET STRUCTURE</span>
            {frames.map((timeframe) => {
              const data = analysis.timeframes?.[timeframe];
              return (
                <p key={`${timeframe}-structure`}>
                  <b>{timeframe}</b> swing H {formatPrice(data?.swingHigh)} / L {formatPrice(data?.swingLow)}
                  {data?.break ? ` | ${data.break.type} close ${formatPrice(data.break.level)}` : " | BOS/CHoCH aniqlanmadi"}
                </p>
              );
            })}
            <p><b>OB</b> avtomatik belgilanmadi; displacement va keyingi BOS alohida tasdiqlanmagan.</p>
          </div>
          <div className="detail-block">
            <span className="detail-label">PREMIUM / DISCOUNT</span>
            {range ? <p>H4 range {formatPrice(range.low)} - {formatPrice(range.high)}; EQ {formatPrice(range.eq)}; zona: {range.zone}.</p> : <p>Tanlangan H4 range aniqlanmadi.</p>}
            <p>{analysis.location?.reason || "Joylashuv aniqlanmadi."}</p>
            <span className="detail-label detail-label-gap">H1 FVG</span>
            {analysis.fvg?.H1 ? <p>{analysis.fvg.H1.direction} [{formatPrice(analysis.fvg.H1.low)}, {formatPrice(analysis.fvg.H1.high)}], {analysis.fvg.H1.state}.</p> : <p>Aniqlanmadi yoki to'liq to'lgan.</p>}
            <span className="detail-label detail-label-gap">H4 FVG</span>
            {analysis.fvg?.H4 ? <p>{analysis.fvg.H4.direction} [{formatPrice(analysis.fvg.H4.low)}, {formatPrice(analysis.fvg.H4.high)}], {analysis.fvg.H4.state}.</p> : <p>Aniqlanmadi yoki to'liq to'lgan.</p>}
          </div>
          <div className="detail-block">
            <span className="detail-label">LIKVIDLIK / TASDIQ</span>
            <p>{analysis.liquidity?.tolerance || "EQH/EQL tolerance aniqlanmadi."}</p>
            <p>EQH: {analysis.liquidity?.eqh?.length ? analysis.liquidity.eqh.map((item) => `${formatPrice(item.price)} (tol ${formatPrice(item.tolerance)})`).join(", ") : "aniqlanmadi"}</p>
            <p>EQL: {analysis.liquidity?.eql?.length ? analysis.liquidity.eql.map((item) => `${formatPrice(item.price)} (tol ${formatPrice(item.tolerance)})`).join(", ") : "aniqlanmadi"}</p>
            <p>Sweep: {analysis.liquidity?.sweep ? `${analysis.liquidity.sweep.direction}, ${formatPrice(analysis.liquidity.sweep.level)}` : "oxirgi shamda aniqlanmadi"}</p>
            <p>Trigger: {analysis.trigger ? `${analysis.trigger.type}; ${analysis.trigger.confirmed ? "yopilgan" : "kutilmoqda"}; daraja ${formatPrice(analysis.trigger.level)}` : "aniqlanmadi"}</p>
          </div>
          <div className="detail-block">
            <span className="detail-label">INDIKATORLAR / VOLUME</span>
            <p>H1 EMA20 {formatPrice(analysis.indicators?.ema20)} / EMA50 {formatPrice(analysis.indicators?.ema50)}</p>
            <p>EMA200 {formatPrice(analysis.indicators?.ema200)} / RSI14 {analysis.indicators?.rsi14 == null ? "hisoblab bo'lmaydi" : analysis.indicators.rsi14.toFixed(2)}</p>
            <p>ATR14 {formatPrice(analysis.indicators?.atr14)}</p>
            <p>{analysis.volumeType || "Volume manbasi tekshirilmagan; signalga qo'shilmaydi."}</p>
          </div>
        </div>

        <div className="detail-result">
          <span className="detail-label">SAVDO REJASI</span>
          {isSignal ? (
            <div className="detail-level-row">
              <span>Entry <b>{formatPrice(analysis.levels?.entry)}</b></span>
              <span>SL <b>{formatPrice(analysis.levels?.sl)}</b></span>
              <span>TP1 <b>{formatPrice(analysis.levels?.tp1)}</b></span>
              <span>TP2 <b>{formatPrice(analysis.levels?.tp2)}</b></span>
              <span>TP3 <b>{formatPrice(analysis.levels?.tp3)}</b></span>
              {analysis.rr?.map((item, index) => <span key={`${analysis.asset}-rr-${index}`}>TP{index + 1} sof R:R <b>{item.net?.toFixed(2) ?? "-"}</b></span>)}
              {analysis.positionSize && <span>Hajm <b>{analysis.positionSize.lots} lot</b></span>}
            </div>
          ) : <p className="detail-no-plan">N/A - {stale ? "natija eskirgan" : "WAIT yoki NO TRADE holatida Entry, SL va TP berilmaydi."} Joriy savdo rejasi yo'q.</p>}
          <div className="detail-evidence">
            <div><span className="detail-label">MUSTAQIL DALILLAR</span>{analysis.evidence?.length ? analysis.evidence.map((item, index) => <p key={`${analysis.asset}-evidence-${index}`}>{index + 1}. {item}</p>) : <p>{analysis.reasons?.join(" ") || "Dalil yetishmaydi."}</p>}</div>
            <div><span className="detail-label">ALTERNATIV / BEKOR BO'LISHI</span><p>{analysis.alternative || "Aniqlanmadi."}</p><p>{analysis.invalidation || "Strukturaviy shart aniqlanmadi."}</p><p>Fundamental: tasdiqlanmagan. Savdo sessiyasi: aniqlanmadi.</p></div>
          </div>
        </div>
      </div>
    </details>
  );
}

function App() {
  const [page, setPage] = useState<Page>("overview");
  const [settings, setSettings] = useState<BotSettings>(loadSettings);
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [apiOnline, setApiOnline] = useState(false);
  const [apiError, setApiError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [clock, setClock] = useState(Date.now());

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const data = await apiRequest<BotStatus>("/api/status");
        if (!active) return;
        setStatus(data);
        setApiOnline(true);
        setApiError("");
      } catch {
        if (!active) return;
        setApiOnline(false);
        setApiError("Backend server ulanmagan. Jonli narx yoki tahlil mavjud emas.");
      }
    };
    void poll();
    const pollTimer = window.setInterval(poll, 20_000);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 5_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const activeClock = status?.serverTime ? new Date(status.serverTime).getTime() : clock;
  const budget = Number(settings.balanceUsd) * Number(settings.riskPercent) / 100;
  const validBudget = Number.isFinite(budget) && Number(settings.balanceUsd) >= 20 && Number(settings.balanceUsd) <= 1000;

  function updateAccountField(field: "balanceUsd" | "riskPercent", value: string) {
    setSettings((current) => ({ ...current, [field]: value }));
  }

  function updateAssetField(asset: AssetKey, field: keyof AssetSettings, value: string | boolean) {
    setSettings((current) => ({
      ...current,
      assets: {
        ...current.assets,
        [asset]: { ...current.assets[asset], [field]: value },
      },
    }));
  }

  async function saveSettings() {
    const errors = getClientErrors(settings);
    if (errors.length) {
      setNotice(errors[0]);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    if (!apiOnline) {
      setNotice("Sozlamalar ushbu brauzerda saqlandi. Bot serveri ulanmagan.");
      return;
    }
    setBusy("save");
    try {
      const response = await apiRequest<{ warnings: string[] }>("/api/settings", settings);
      setNotice(response.warnings.length ? `Saqlandi. ${response.warnings[0]}` : "Sozlamalar saqlandi.");
      const refreshed = await apiRequest<BotStatus>("/api/status");
      setStatus(refreshed);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Sozlamalarni serverga yuborib bo'lmadi.");
    } finally {
      setBusy("");
    }
  }

  async function startBot() {
    const errors = getClientErrors(settings);
    if (errors.length) {
      setPage("settings");
      setNotice(errors[0]);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    setBusy("start");
    try {
      const response = await apiRequest<{ running: boolean; warnings: string[] }>("/api/start", settings);
      const refreshed = await apiRequest<BotStatus>("/api/status");
      setStatus(refreshed);
      setNotice(response.warnings.length ? `Skaner ishga tushdi. ${response.warnings[0]}` : "24/5 skaner ishga tushdi.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Botni ishga tushirib bo'lmadi.");
    } finally {
      setBusy("");
    }
  }

  async function stopBot() {
    setBusy("stop");
    try {
      await apiRequest("/api/stop", {});
      const refreshed = await apiRequest<BotStatus>("/api/status");
      setStatus(refreshed);
      setNotice("Skaner to'xtatildi.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Botni to'xtatib bo'lmadi.");
    } finally {
      setBusy("");
    }
  }

  async function testTelegram() {
    setBusy("telegram");
    try {
      const response = await apiRequest<{ message: string }>("/api/test-telegram", {});
      setNotice(response.message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Telegram test xabari yuborilmadi.");
    } finally {
      setBusy("");
    }
  }

  const currentTitle = page === "overview" ? "Bozor kuzatuvi" : page === "signals" ? "Signal jurnali" : "Bot sozlamalari";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <div className="brand-mark"><span className="brand-stem" /><span className="brand-cut" /></div>
          <div className="brand-copy"><strong>MEZON</strong><span>MARKET WATCH</span></div>
        </div>

        <div className="sidebar-caption">ISH MAYDONI</div>
        <nav className="side-nav" aria-label="Asosiy navigatsiya">
          <button className={page === "overview" ? "nav-link active" : "nav-link"} onClick={() => setPage("overview")}>
            <Icon name="overview" /><span>Umumiy ko'rinish</span><b>01</b>
          </button>
          <button className={page === "signals" ? "nav-link active" : "nav-link"} onClick={() => setPage("signals")}>
            <Icon name="signals" /><span>Signal jurnali</span><b>{status?.history?.length ? String(status.history.length).padStart(2, "0") : "00"}</b>
          </button>
          <button className={page === "settings" ? "nav-link active" : "nav-link"} onClick={() => setPage("settings")}>
            <Icon name="settings" /><span>Sozlamalar</span><b>03</b>
          </button>
        </nav>

        <div className="sidebar-bottom">
          <div className="server-indicator">
            <span className={`status-light ${status?.running ? "is-running" : apiOnline ? "is-idle" : "is-offline"}`} />
            <span>{status?.running ? "Skaner ishlayapti" : apiOnline ? "Server tayyor" : "Server ulanmagan"}</span>
          </div>
          <p>Faqat tahlil va xabarnoma. Buyurtma ijrosi o'chirilgan.</p>
          <div className="sidebar-version"><span>MEZON / 1.0</span><span>UTC+5</span></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb"><span>MEZON</span><i>/</i><strong>{currentTitle}</strong></div>
          <div className="topbar-meta">
            <div className="clock-block"><span>TOSHKENT VAQTI</span><strong>{formatDate(new Date(activeClock).toISOString())}</strong></div>
            <span className={`connection-badge ${apiOnline ? "connected" : "disconnected"}`}><i />{apiOnline ? "API ULANGAN" : "API OFFLINE"}</span>
          </div>
        </header>

        <div className="page-content" key={page}>
          {page === "overview" && (
            <OverviewPage
              status={status}
              apiOnline={apiOnline}
              apiError={apiError}
              settings={settings}
              validBudget={validBudget}
              budget={budget}
              busy={busy}
              onStart={startBot}
              onStop={stopBot}
              onOpenSettings={() => setPage("settings")}
            />
          )}
          {page === "signals" && <SignalsPage history={status?.history || []} />}
          {page === "settings" && (
            <SettingsPage
              status={status}
              settings={settings}
              budget={budget}
              validBudget={validBudget}
              busy={busy}
              onAccountChange={updateAccountField}
              onAssetChange={updateAssetField}
              onSave={saveSettings}
              onTestTelegram={testTelegram}
              apiOnline={apiOnline}
            />
          )}
        </div>
        <footer className="app-footer">
          <span><Icon name="shield" /> Avval kapitalni himoya qil, keyin imkoniyat izla.</span>
          <span>TA'LIMIY TAHLIL / MOLIYAVIY MASLAHAT EMAS</span>
        </footer>
      </main>

      {notice && <div className="toast" role="status"><span className="toast-mark"><Icon name="check" /></span><span>{notice}</span><button onClick={() => setNotice("")} aria-label="Xabarni yopish">x</button></div>}
    </div>
  );
}

function OverviewPage({
  status,
  apiOnline,
  apiError,
  settings,
  validBudget,
  budget,
  busy,
  onStart,
  onStop,
  onOpenSettings,
}: {
  status: BotStatus | null;
  apiOnline: boolean;
  apiError: string;
  settings: BotSettings;
  validBudget: boolean;
  budget: number;
  busy: string;
  onStart: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
}) {
  const running = Boolean(status?.running);
  return (
    <>
      <section className="page-heading animate-in">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> AVVAL DALIL. KEYIN QAROR.</div>
          <h1>Bozor kuzatuvi<span>.</span></h1>
          <p>XAU/USD va BTC/USDT uchun yopilgan shamlar, struktura va risk filtri.</p>
        </div>
        <div className="heading-actions">
          <div className="schedule-label"><span>SKAN REJASI</span><strong>{status?.schedule || "Dushanba-Juma, UTC; har 15 daqiqa"}</strong></div>
          <button className={running ? "button button-stop" : "button button-primary"} onClick={running ? onStop : onStart} disabled={busy === "start" || busy === "stop"}>
            <span className={running ? "button-dot stop-dot" : "button-dot"} />
            {busy === "start" ? "Ulanmoqda..." : busy === "stop" ? "To'xtatilmoqda..." : running ? "Botni to'xtatish" : "Botni ishga tushirish"}
            {!running && <Icon name="arrow" />}
          </button>
        </div>
      </section>

      <div className={`connection-notice ${apiOnline ? "notice-ready" : "notice-offline"}`}>
        <div className="notice-symbol"><Icon name={apiOnline ? "pulse" : "shield"} /></div>
        <div className="notice-copy">
          <strong>{apiOnline ? (running ? "Skaner faol" : "Server ulangan, skaner to'xtatilgan") : "Jonli ma'lumot manbasi ulanmagan"}</strong>
          <p>{apiOnline ? status?.lastScanError || "Signal faqat OHLCV tekshiruvi, TF mosligi, yopilgan trigger va sof R:R >= 1:2 shartlaridan o'tsa yuboriladi." : apiError || "Backend ishga tushmaguncha narx, timeframe va signal ko'rsatilmaydi."}</p>
        </div>
        <button className="text-button" onClick={onOpenSettings}>Ulanish sozlamalari <Icon name="arrow" /></button>
      </div>

      {status?.warnings?.length ? (
        <div className="warning-line"><span className="warning-mark">!</span><span>{status.warnings[0]}</span><button onClick={onOpenSettings}>Tuzatish <Icon name="arrow" /></button></div>
      ) : null}

      <section className="market-section animate-in-delay">
        <div className="section-heading">
          <div><span className="section-index">01 / INSTRUMENTLAR</span><h2>Faol kuzatuv</h2></div>
          <span className="source-note">Oxirgi yopilgan M15 sham / joriy narx emas</span>
        </div>
        <div className="market-board">
          <MarketRow asset="BTCUSDT" analysis={status?.latest?.BTCUSDT} enabled={settings.assets.BTCUSDT.enabled} isRunning={apiOnline && running && settings.assets.BTCUSDT.enabled} />
          <MarketRow asset="XAUUSD" analysis={status?.latest?.XAUUSD} enabled={settings.assets.XAUUSD.enabled} isRunning={apiOnline && running && settings.assets.XAUUSD.enabled} />
        </div>
      </section>

      <section className="overview-lower animate-in-late">
        <div className="analysis-flow">
          <div className="section-heading compact-heading">
            <div><span className="section-index">02 / QAROR ZANJIRI</span><h2>Filtrlar ketma-ketligi</h2></div>
          </div>
          <div className={`flow-track ${running ? "flow-active" : ""}`}>
            <FlowStep number="01" title="Kontekst" description="D1 swing bias" />
            <FlowStep number="02" title="Struktura" description="H4 va H1" />
            <FlowStep number="03" title="Joylashuv" description="Premium / Discount" />
            <FlowStep number="04" title="Trigger" description="Yopilgan M15" />
          </div>
          <div className="flow-footnote"><span className="mini-pulse" /> Ochiq sham tasdiq hisoblanmaydi. Trigger bo'lmasa WAIT, ma'lumot yoki xarajat yetishmasa NO TRADE.</div>
        </div>

        <div className="risk-summary">
          <div className="risk-summary-head"><span className="section-index">03 / RISK CHEGARASI</span><Icon name="shield" /></div>
          <h2>Risk - qat'iy chegara.</h2>
          <div className="risk-data-row"><span>Balans diapazoni</span><strong>$20 - $1,000</strong></div>
          <div className="risk-data-row"><span>Joriy risk budjeti</span><strong>{validBudget ? `$${budget.toFixed(2)}` : "Sozlanmagan"}</strong></div>
          <div className="risk-data-row"><span>Bir signalga risk</span><strong>{settings.riskPercent || "-"}%</strong></div>
          <p>Depozit hajmi Entry/SL/TP narxini o'zgartirmaydi. U faqat stopgacha bo'lgan risk budjeti va lot hisobiga ta'sir qiladi.</p>
          <button className="text-button" onClick={onOpenSettings}>Riskni sozlash <Icon name="arrow" /></button>
        </div>
      </section>

      <div className="overview-note"><span>Manba holati</span><p>{status?.environment?.btcFeed || "Binance Spot public API"} / {status?.environment?.goldFeed || "Twelve Data XAU/USD"}. XAU/USD uchun API kaliti kerak. Narxlar broker kotirovkasi bilan farq qilishi mumkin.</p></div>
    </>
  );
}

function FlowStep({ number, title, description }: { number: string; title: string; description: string }) {
  return (
    <div className="flow-step">
      <span className="flow-number">{number}</span>
      <strong>{title}</strong>
      <small>{description}</small>
    </div>
  );
}

function SignalsPage({ history }: { history: HistoryRow[] }) {
  return (
    <>
      <section className="page-heading animate-in">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> FAOL VA O'TGAN TEKSHIRUVLAR</div>
          <h1>Signal jurnali<span>.</span></h1>
          <p>Har bir holatning ma'lumot sifati, qarori va yuborish natijasi qayd etiladi.</p>
        </div>
        <div className="journal-count"><strong>{String(history.length).padStart(2, "0")}</strong><span>OXIRGI YOZUVLAR</span></div>
      </section>

      <section className="journal-section">
        <div className="journal-header"><span>VAQT / TOSHKENT</span><span>INSTRUMENT</span><span>QAROR</span><span>MA'LUMOT</span><span>OXIRGI M15 CLOSE</span><span>HOLAT</span></div>
        {history.length ? history.map((row) => (
          <details className="journal-row" key={row.id}>
            <summary>
              <span className="journal-time">{formatDate(row.checkedAt)}</span>
              <span className="journal-asset">{row.label}</span>
              <span><DecisionTag value={row.decision} /></span>
              <span><QualityTag value={row.dataQuality} /></span>
              <span className="journal-price">{row.lastClose === null ? "-" : formatPrice(row.lastClose)}</span>
              <span className="journal-open">Tafsilot <b>+</b></span>
            </summary>
            <div className="journal-detail">
              {(row.decision === "BUY" || row.decision === "SELL") && row.levels ? (
                <div className="journal-levels">
                  <span>Entry <strong>{formatPrice(row.levels.entry)}</strong></span>
                  <span>SL <strong>{formatPrice(row.levels.sl)}</strong></span>
                  <span>TP1 <strong>{formatPrice(row.levels.tp1)}</strong></span>
                  <span>TP2 <strong>{formatPrice(row.levels.tp2)}</strong></span>
                </div>
              ) : <div className="journal-no-plan">N/A - WAIT yoki NO TRADE holatida Entry, SL va TP berilmaydi.</div>}
              {row.reasons?.map((reason, index) => <p key={`${row.id}-reason-${index}`}>{reason}</p>)}
              {row.notification && <p className="journal-notification">Telegram: {row.notification}</p>}
            </div>
          </details>
        )) : (
          <div className="empty-journal">
            <div className="empty-grid"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
            <strong>Hali tekshiruv yozuvi yo'q</strong>
            <p>Serverni sozlab ishga tushiring. Ma'lumot oqimi bo'lmaguncha narx va signal yaratilmaydi.</p>
          </div>
        )}
      </section>
      <div className="journal-disclaimer"><Icon name="shield" /><span>Jurnal natijalari tarixiy yoki joriy ma'lumotdan keladi; yutuq ehtimoli yoki foyda kafolati emas.</span></div>
    </>
  );
}

function SettingsPage({
  status,
  settings,
  budget,
  validBudget,
  busy,
  onAccountChange,
  onAssetChange,
  onSave,
  onTestTelegram,
  apiOnline,
}: {
  status: BotStatus | null;
  settings: BotSettings;
  budget: number;
  validBudget: boolean;
  busy: string;
  onAccountChange: (field: "balanceUsd" | "riskPercent", value: string) => void;
  onAssetChange: (asset: AssetKey, field: keyof AssetSettings, value: string | boolean) => void;
  onSave: () => void;
  onTestTelegram: () => void;
  apiOnline: boolean;
}) {
  const btcBarsReceived = Boolean(status?.latest?.BTCUSDT?.lastClose !== null && status?.latest?.BTCUSDT?.lastClose !== undefined && status?.latest?.BTCUSDT?.quality !== "Baholab bo'lmaydi");
  const goldBarsReceived = Boolean(status?.latest?.XAUUSD?.lastClose !== null && status?.latest?.XAUUSD?.lastClose !== undefined && status?.latest?.XAUUSD?.quality !== "Baholab bo'lmaydi");
  return (
    <>
      <section className="page-heading animate-in">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> HISOB / BROKER / XABARLAR</div>
          <h1>Bot sozlamalari<span>.</span></h1>
          <p>Maxfiy tokenlar faqat serverdagi .env faylida turadi. Brauzerda faqat risk va kontrakt maydonlari saqlanadi.</p>
        </div>
        <div className="settings-state"><span className={`status-light ${apiOnline ? "is-idle" : "is-offline"}`} />{apiOnline ? "Server ulangan" : "Faqat brauzer sozlamasi"}</div>
      </section>

      <section className="settings-section account-section">
        <div className="settings-section-heading">
          <div><span className="section-index">01 / HISOB</span><h2>Risk limiti</h2></div>
          <div className="risk-budget-box"><span>Bir setup uchun risk summasi</span><strong>{validBudget ? `$${budget.toFixed(2)}` : "-"}</strong></div>
        </div>
        <div className="account-fields">
          <NumericField label="Depozit (USD)" value={settings.balanceUsd} min={20} max={1000} step="1" onChange={(value) => onAccountChange("balanceUsd", value)} hint="Ruxsat etilgan diapazon: $20-$1,000." />
          <NumericField label="Bir setupga risk (%)" value={settings.riskPercent} min={0.1} max={1} step="0.1" onChange={(value) => onAccountChange("riskPercent", value)} hint="Maksimal chegara 1%. Default: 0.5%. Shaxsiy tavsiya emas." />
          <div className="risk-explain"><Icon name="shield" /><p>Entry, SL va TP bozor strukturasidan hisoblanadi. Depozit ularni siljitmaydi; faqat pozitsiya hajmi va risk summasini cheklaydi.</p></div>
        </div>
      </section>

      <section className="settings-section asset-settings-section">
        <div className="settings-section-heading">
          <div><span className="section-index">02 / BROKER SPETSIFIKATSIYASI</span><h2>Ijro xarajatlari va hajm</h2></div>
          <span className="section-aside">To'liq ma'lumot bo'lmasa BUY/SELL yuborilmaydi.</span>
        </div>
        <p className="settings-description">Narx oqimi Binance va Twelve Data'dan olinadi; bu sizning broker kotirovkangiz emas. Broker contract size, tick va round-trip xarajatlarini aynan hisobingizdan kiriting.</p>
        <AssetSettingsBlock asset="BTCUSDT" label="BTC / USDT" baseUnit="1 BTC" quoteUnit="USDT" settings={settings.assets.BTCUSDT} onChange={onAssetChange} />
        <AssetSettingsBlock asset="XAUUSD" label="XAU / USD" baseUnit="1 troy ounce" quoteUnit="USD" settings={settings.assets.XAUUSD} onChange={onAssetChange} />
      </section>

      <section className="settings-section connection-section">
        <div className="settings-section-heading">
          <div><span className="section-index">03 / ULANISHLAR</span><h2>Server va xabar kanali</h2></div>
          <span className={`connection-badge ${apiOnline ? "connected" : "disconnected"}`}><i />{apiOnline ? "API ULANGAN" : "API OFFLINE"}</span>
        </div>
        <div className="connection-list">
          <ConnectionLine title="BTC/USDT ma'lumoti" source={status?.environment?.btcFeed || "Binance Spot public API"} ready={btcBarsReceived} stateLabel={btcBarsReceived ? "SHAMLAR OLINDI" : "KUTILMOQDA"} note="Klines, 300 sham / timeframe" />
          <ConnectionLine title="XAU/USD ma'lumoti" source={status?.environment?.goldFeedConfigured ? "Twelve Data API key mavjud" : "Twelve Data API key topilmadi"} ready={goldBarsReceived} stateLabel={goldBarsReceived ? "SHAMLAR OLINDI" : "KUTILMOQDA"} note="TWELVE_DATA_API_KEY talab qilinadi" />
          <ConnectionLine title="Telegram Bot API" source={status?.environment?.telegramConfigured ? "Token va chat ID sozlangan" : "Token yoki chat ID topilmadi"} ready={Boolean(status?.environment?.telegramConfigured)} stateLabel={status?.environment?.telegramConfigured ? "KALIT SOZLANGAN" : "KUTILMOQDA"} note="Test xabari bilan tekshiring" />
        </div>
        <div className="connection-actions">
          <button className="button button-secondary" onClick={onTestTelegram} disabled={busy === "telegram" || !apiOnline}>
            {busy === "telegram" ? "Tekshirilmoqda..." : "Telegram test xabari"}<Icon name="arrow" />
          </button>
          <span>Serverni ishga tushirish va .env sozlash bo'yicha yo'riqnoma loyiha README faylida.</span>
        </div>
      </section>

      {status?.warnings?.length ? (
        <section className="config-warnings"><span className="warning-mark">!</span><div><strong>Ishga tushirishdan oldin</strong>{status.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div></section>
      ) : null}

      <div className="settings-footer">
        <p>Hafta ichi UTC jadvali, 15 daqiqalik skan. Doimiy ishlashi uchun server 24/5 yoqilgan qolishi kerak.</p>
        <button className="button button-primary" onClick={onSave} disabled={busy === "save"}>
          {busy === "save" ? "Saqlanmoqda..." : "Sozlamalarni saqlash"}<Icon name="arrow" />
        </button>
      </div>
    </>
  );
}

function AssetSettingsBlock({
  asset,
  label,
  baseUnit,
  quoteUnit,
  settings,
  onChange,
}: {
  asset: AssetKey;
  label: string;
  baseUnit: string;
  quoteUnit: string;
  settings: AssetSettings;
  onChange: (asset: AssetKey, field: keyof AssetSettings, value: string | boolean) => void;
}) {
  return (
    <div className={`asset-settings ${settings.enabled ? "" : "asset-settings-off"}`}>
      <div className="asset-settings-head">
        <div className="asset-settings-title"><span className={`asset-dot ${asset === "BTCUSDT" ? "btc-dot" : "gold-dot"}`} /><div><strong>{label}</strong><small>Manba qiymati: {baseUnit} / {quoteUnit}</small></div></div>
        <label className="switch-control"><input type="checkbox" checked={settings.enabled} onChange={(event) => onChange(asset, "enabled", event.target.checked)} /><span className="switch-track" /><span>{settings.enabled ? "Kuzatuv yoqilgan" : "Kuzatuv o'chirilgan"}</span></label>
      </div>
      <div className="identity-grid">
        <TextField label="Broker / birja" value={settings.brokerName} onChange={(value) => onChange(asset, "brokerName", value)} hint="Narx manbasi bilan farq bo'lsa, signalni ijro qilmang." />
        <SelectField label="Instrument turi" value={settings.instrumentType} onChange={(value) => onChange(asset, "instrumentType", value)} options={["Spot", "Forex", "CFD", "Fyuchers", "Boshqa"]} />
      </div>
      <div className="spec-grid">
        <NumericField label="Tick size" value={settings.tickSize} onChange={(value) => onChange(asset, "tickSize", value)} hint="Narx aniqligi." />
        <NumericField label="Round-trip xarajat / birlik" value={settings.roundTripCostPerUnit} min={0} onChange={(value) => onChange(asset, "roundTripCostPerUnit", value)} hint={`Spread + komissiya + slippage; ${quoteUnit} / ${baseUnit}.`} />
        <NumericField label="Underlying birlik / 1 lot" value={settings.contractUnitsPerLot} min={0} onChange={(value) => onChange(asset, "contractUnitsPerLot", value)} hint="Broker kontrakt hajmi." />
        <NumericField label="Lot qadami" value={settings.lotStep} min={0} onChange={(value) => onChange(asset, "lotStep", value)} hint="Hajm yaxlitlanadigan qadam." />
        <NumericField label="Minimal lot" value={settings.minLot} min={0} onChange={(value) => onChange(asset, "minLot", value)} />
        <NumericField label="Maksimal lot" value={settings.maxLot} min={0} onChange={(value) => onChange(asset, "maxLot", value)} />
        <NumericField label="Quote -> hisob valyutasi" value={settings.quoteToAccountRate} min={0} onChange={(value) => onChange(asset, "quoteToAccountRate", value)} hint={`${quoteUnit} dan USD hisob valyutasiga konvertatsiya.`} />
      </div>
    </div>
  );
}

function ConnectionLine({ title, source, ready, note, stateLabel }: { title: string; source: string; ready: boolean; note: string; stateLabel?: string }) {
  return (
    <div className="connection-line">
      <span className={`connection-light ${ready ? "connection-light-on" : ""}`} />
      <div className="connection-line-copy"><strong>{title}</strong><span>{source}</span></div>
      <small>{note}</small>
      <b className={ready ? "connection-state-on" : "connection-state-off"}>{stateLabel || (ready ? "SOZLANGAN" : "KUTILMOQDA")}</b>
    </div>
  );
}

export default App;