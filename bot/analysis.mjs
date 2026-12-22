const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const REQUIRED_TIMEFRAMES = ["D1", "H4", "H1", "M15"];
const FRESHNESS_LIMITS = { H4: 8 * HOUR, H1: 3 * HOUR, M15: 20 * MINUTE };

const isFiniteNumber = (value) => Number.isFinite(Number(value));

export function validateSeries(bars, { intervalMs, market }) {
  const errors = [];
  if (!Array.isArray(bars) || bars.length < 50) {
    return { ok: false, errors: ["Kamida 50 ta yopilgan sham kerak."], gaps: 0 };
  }

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (![bar.timestamp, bar.closeTime, bar.open, bar.high, bar.low, bar.close].every(isFiniteNumber)) {
      errors.push(`OHLC yoki vaqt maydoni yaroqsiz (qator ${i + 1}).`);
      break;
    }
    if (bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) || bar.high < bar.low) {
      errors.push(`OHLC tekshiruvi o'tmadi (qator ${i + 1}).`);
      break;
    }
    if (i > 0 && bar.timestamp <= bars[i - 1].timestamp) {
      errors.push("Shamlar vaqti o'sish tartibida emas yoki dublikat bor.");
      break;
    }
  }

  let gaps = 0;
  if (errors.length === 0) {
    const lookbackStart = 1;
    const threshold = intervalMs * (market === "XAUUSD" ? 6 : 2.5);
    for (let i = lookbackStart; i < bars.length; i += 1) {
      const gap = bars[i].timestamp - bars[i - 1].timestamp;
      if (gap > threshold && !isWeekendClosure(bars[i - 1].timestamp, bars[i].timestamp, market)) gaps += 1;
    }
    if (gaps > 0) errors.push(`Oxirgi shamlar orasida ${gaps} ta katta vaqt bo'shlig'i bor.`);
  }

  return { ok: errors.length === 0, errors, gaps };
}

function isWeekendClosure(previousTimestamp, nextTimestamp, market) {
  if (market !== "XAUUSD") return false;
  const gap = nextTimestamp - previousTimestamp;
  const previousDay = new Date(previousTimestamp).getUTCDay();
  const nextDay = new Date(nextTimestamp).getUTCDay();
  return gap >= 30 * HOUR && previousDay === 5 && (nextDay === 0 || nextDay === 1);
}

export function findSwings(bars, n = 2) {
  const highs = [];
  const lows = [];

  for (let i = n; i < bars.length - n; i += 1) {
    const left = bars.slice(i - n, i);
    const right = bars.slice(i + 1, i + n + 1);
    if (left.every((bar) => bars[i].high > bar.high) && right.every((bar) => bars[i].high > bar.high)) {
      highs.push({ index: i, price: bars[i].high, timestamp: bars[i].timestamp });
    }
    if (left.every((bar) => bars[i].low < bar.low) && right.every((bar) => bars[i].low < bar.low)) {
      lows.push({ index: i, price: bars[i].low, timestamp: bars[i].timestamp });
    }
  }

  return { highs, lows };
}

export function classifyBias(swings) {
  if (swings.highs.length < 2 || swings.lows.length < 2) return "neutral";

  const previousHigh = swings.highs.at(-2).price;
  const latestHigh = swings.highs.at(-1).price;
  const previousLow = swings.lows.at(-2).price;
  const latestLow = swings.lows.at(-1).price;

  if (latestHigh > previousHigh && latestLow > previousLow) return "bullish";
  if (latestHigh < previousHigh && latestLow < previousLow) return "bearish";
  return "neutral";
}

function ema(values, period) {
  if (values.length < period) return null;
  let current = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) current = alpha * values[i] + (1 - alpha) * current;
  return current;
}

function atr(bars, period = 14) {
  if (bars.length < period + 1) return null;
  const ranges = [];
  for (let i = 1; i < bars.length; i += 1) {
    ranges.push(Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close),
    ));
  }
  let current = ranges.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (let i = period; i < ranges.length; i += 1) current = (current * (period - 1) + ranges[i]) / period;
  return current;
}

function rsi(bars, period = 14) {
  if (bars.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = bars[i].close - bars[i - 1].close;
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  let averageGain = gain / period;
  let averageLoss = loss / period;
  for (let i = period + 1; i < bars.length; i += 1) {
    const change = bars[i].close - bars[i - 1].close;
    averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (averageLoss === 0) return 100;
  const relativeStrength = averageGain / averageLoss;
  return 100 - 100 / (1 + relativeStrength);
}

export function calculateIndicators(bars) {
  const closes = bars.map((bar) => bar.close);
  return {
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    rsi14: rsi(bars, 14),
    atr14: atr(bars, 14),
  };
}

function findFvgs(bars, maxLookback = 100) {
  const zones = [];
  const start = Math.max(2, bars.length - maxLookback);

  for (let i = start; i < bars.length; i += 1) {
    const first = bars[i - 2];
    const third = bars[i];
    let zone = null;

    if (first.high < third.low) {
      zone = { direction: "bullish", low: first.high, high: third.low, timestamp: bars[i - 1].timestamp };
    } else if (first.low > third.high) {
      zone = { direction: "bearish", low: third.high, high: first.low, timestamp: bars[i - 1].timestamp };
    }
    if (!zone) continue;

    let touched = false;
    let filled = false;
    for (let j = i + 1; j < bars.length; j += 1) {
      if (bars[j].low <= zone.high && bars[j].high >= zone.low) touched = true;
      if (zone.direction === "bullish" && bars[j].low <= zone.low) filled = true;
      if (zone.direction === "bearish" && bars[j].high >= zone.high) filled = true;
      if (filled) break;
    }
    zones.push({ ...zone, state: filled ? "filled" : touched ? "partial" : "unfilled" });
  }

  return zones;
}

function structureBreak(bars, swings, bias) {
  const last = bars.at(-1);
  const high = swings.highs.at(-1);
  const low = swings.lows.at(-1);
  if (!last || !high || !low) return null;

  if (last.close > high.price) {
    return { direction: "bullish", type: bias === "bearish" ? "CHoCH" : "BOS", level: high.price, timestamp: last.closeTime };
  }
  if (last.close < low.price) {
    return { direction: "bearish", type: bias === "bullish" ? "CHoCH" : "BOS", level: low.price, timestamp: last.closeTime };
  }
  return null;
}

function equalLevels(swings, atrValue, key) {
  if (!atrValue || atrValue <= 0) return [];
  const points = swings[key].slice(-8);
  const tolerance = atrValue * 0.1;
  const matches = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      if (Math.abs(points[i].price - points[j].price) <= tolerance) {
        matches.push({ price: (points[i].price + points[j].price) / 2, tolerance });
      }
    }
  }
  return matches.slice(-3);
}

function latestSweep(bars, swings) {
  if (bars.length < 2) return null;
  const last = bars.at(-1);
  const levels = [
    ...swings.highs.slice(-8).map((swing) => ({ direction: "above", price: swing.price })),
    ...swings.lows.slice(-8).map((swing) => ({ direction: "below", price: swing.price })),
  ];

  for (const level of levels.reverse()) {
    if (level.direction === "above" && last.high > level.price && last.close < level.price) {
      return { direction: "high", level: level.price, timestamp: last.closeTime };
    }
    if (level.direction === "below" && last.low < level.price && last.close > level.price) {
      return { direction: "low", level: level.price, timestamp: last.closeTime };
    }
  }
  return null;
}

function rangeFromSwings(swings) {
  const high = swings.highs.at(-1);
  const low = swings.lows.at(-1);
  if (!high || !low || high.price <= low.price) return null;
  return { high: high.price, low: low.price, eq: (high.price + low.price) / 2 };
}

function businessDaysSince(timestamp, now) {
  const start = new Date(timestamp);
  const end = new Date(now);
  let day = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1);
  const endDay = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  let count = 0;
  while (day <= endDay) {
    const weekday = new Date(day).getUTCDay();
    if (weekday >= 1 && weekday <= 5) count += 1;
    day += DAY;
  }
  return count;
}

function freshnessIssues(series, now) {
  const issues = [];
  for (const timeframe of REQUIRED_TIMEFRAMES) {
    const bars = series[timeframe]?.bars;
    if (!bars?.length) {
      issues.push(`${timeframe} ma'lumoti berilmagan.`);
      continue;
    }
    const last = bars.at(-1);
    if (last.closeTime > now) {
      issues.push(`${timeframe} oxirgi sham hali yopilmagan.`);
      continue;
    }
    if (timeframe === "D1") {
      if (businessDaysSince(last.closeTime, now) > 2) issues.push("D1 ma'lumoti 2 ish kunidan eski.");
      continue;
    }
    if (now - last.closeTime > FRESHNESS_LIMITS[timeframe]) {
      issues.push(`${timeframe} ma'lumoti belgilangan yangilik chegarasidan eski.`);
    }
  }
  return issues;
}

function stepDecimals(step) {
  const text = String(step).toLowerCase();
  if (text.includes("e-")) return Number(text.split("e-")[1]) + 1;
  return (text.split(".")[1] || "").length;
}

function roundToTick(value, tickSize, direction) {
  const scaled = value / tickSize;
  const rounded = direction === "up" ? Math.ceil(scaled - 1e-10) : direction === "down" ? Math.floor(scaled + 1e-10) : Math.round(scaled);
  return Number((rounded * tickSize).toFixed(Math.min(10, stepDecimals(tickSize) + 2)));
}

function missingSpecFields(spec) {
  const required = [
    "tickSize",
    "roundTripCostPerUnit",
    "contractUnitsPerLot",
    "lotStep",
    "minLot",
    "maxLot",
    "quoteToAccountRate",
  ];
  const missing = required.filter((key) => {
    const value = spec?.[key];
    if (value === null || value === undefined || value === "") return true;
    if (key === "roundTripCostPerUnit") return !Number.isFinite(Number(value)) || Number(value) < 0;
    return !Number.isFinite(Number(value)) || Number(value) <= 0;
  });
  if (typeof spec?.brokerName !== "string" || !spec.brokerName.trim()) missing.push("brokerName");
  if (typeof spec?.instrumentType !== "string" || !spec.instrumentType.trim()) missing.push("instrumentType");
  if (Number(spec?.minLot) > 0 && Number(spec?.maxLot) > 0 && Number(spec.maxLot) < Number(spec.minLot)) {
    missing.push("maxLot >= minLot");
  }
  const step = Number(spec?.lotStep);
  if (step > 0) {
    for (const field of ["minLot", "maxLot"]) {
      const value = Number(spec?.[field]);
      if (value > 0 && Math.abs(value / step - Math.round(value / step)) > 1e-8) missing.push(`${field} lotStep ga mos emas`);
    }
  }
  return missing;
}

function emptyResult({ asset, label, source, series, reason, dataQuality = "Qisman", quality = "Past" }) {
  const m15 = series?.M15?.bars?.at(-1);
  return {
    asset,
    label,
    source,
    checkedAt: new Date().toISOString(),
    decision: "NO TRADE",
    dataQuality,
    quality,
    lastClose: m15?.close ?? null,
    lastCandleAt: m15?.closeTime ? new Date(m15.closeTime).toISOString() : null,
    timeframes: {},
    indicators: null,
    structure: null,
    location: null,
    trigger: null,
    levels: { entry: null, sl: null, tp1: null, tp2: null, tp3: null },
    rr: [],
    positionSize: null,
    reasons: [reason],
    evidence: [],
    alternative: "Yuqori va lokal TF yopilishlari qarama-qarshi yo'nalishni tasdiqlamaguncha yangi ssenariy yo'q.",
    invalidation: "Ma'lumot yetarli emas; strukturaviy bekor nuqtasi aniqlanmadi.",
    liquidity: null,
    fvg: null,
    premiumDiscount: null,
  };
}

function priceTargets(direction, entry, series, tickSize) {
  const values = [];
  for (const timeframe of ["H1", "H4"]) {
    const swings = findSwings(series[timeframe].bars, 2);
    const points = direction === "BUY" ? swings.highs : swings.lows;
    for (const point of points) {
      if (direction === "BUY" ? point.price > entry : point.price < entry) {
        values.push({ price: point.price, source: `${timeframe} tasdiqlangan swing` });
      }
    }
  }

  const ordered = values.sort((a, b) => direction === "BUY" ? a.price - b.price : b.price - a.price);
  const unique = [];
  for (const point of ordered) {
    const duplicate = unique.some((item) => Math.abs(item.price - point.price) < tickSize * 0.5);
    if (!duplicate) unique.push(point);
  }
  return unique.slice(0, 3);
}

function calculateRR(direction, entry, stop, target, cost) {
  const risk = direction === "BUY" ? entry - stop : stop - entry;
  const reward = direction === "BUY" ? target - entry : entry - target;
  const netRisk = risk + cost;
  const netReward = reward - cost;
  return {
    gross: risk > 0 ? reward / risk : null,
    net: netRisk > 0 ? netReward / netRisk : null,
    grossReward: reward,
    grossRisk: risk,
    netReward,
    netRisk,
  };
}

function buildPositionSize({ spec, account, stopDistance, costPerUnit }) {
  const riskBudget = account.balanceUsd * account.riskPercent / 100;
  const riskPerUnderlyingUnit = (stopDistance + costPerUnit) * spec.quoteToAccountRate;
  if (riskPerUnderlyingUnit <= 0) return { error: "Birlik risk qiymati yaroqsiz." };

  const maxUnderlyingUnits = riskBudget / riskPerUnderlyingUnit;
  const rawLots = maxUnderlyingUnits / spec.contractUnitsPerLot;
  const steppedLots = Math.floor(rawLots / spec.lotStep + 1e-10) * spec.lotStep;
  const cappedLots = Math.floor(Math.min(steppedLots, spec.maxLot) / spec.lotStep + 1e-10) * spec.lotStep;
  const lots = Number(cappedLots.toFixed(Math.min(10, stepDecimals(spec.lotStep) + 2)));

  if (lots < spec.minLot) return { error: "Risk budjeti brokerning minimal lotidan kichik hajm beradi." };

  const underlyingUnits = lots * spec.contractUnitsPerLot;
  const riskAtStop = underlyingUnits * riskPerUnderlyingUnit;
  return {
    lots,
    underlyingUnits,
    riskBudget,
    riskAtStop,
    riskPercent: account.riskPercent,
    contractUnitsPerLot: spec.contractUnitsPerLot,
  };
}

function setupLocation(direction, setupPrice, h4Range, h1Swings, h1Atr, h1Fvgs) {
  if (!h4Range || !h1Atr || h1Atr <= 0) return { ok: false, reason: "H4 range yoki H1 ATR yetarli emas." };
  const isDiscount = setupPrice < h4Range.eq;
  const isPremium = setupPrice > h4Range.eq;
  const sideMatches = direction === "BUY" ? isDiscount : isPremium;
  const nearbySwing = (direction === "BUY" ? h1Swings.lows : h1Swings.highs)
    .slice(-8)
    .some((swing) => Math.abs(setupPrice - swing.price) <= h1Atr * 0.35);
  const fvgDirection = direction === "BUY" ? "bullish" : "bearish";
  const inFvg = h1Fvgs.some((zone) => zone.direction === fvgDirection && zone.state !== "filled" && setupPrice >= zone.low && setupPrice <= zone.high);
  return {
    ok: sideMatches && (nearbySwing || inFvg),
    side: isDiscount ? "discount" : isPremium ? "premium" : "equilibrium",
    price: setupPrice,
    range: h4Range,
    nearbySwing,
    inFvg,
    reason: sideMatches && (nearbySwing || inFvg)
      ? `${isDiscount ? "Discount" : "Premium"} va ${nearbySwing ? "H1 swing" : "H1 FVG"} mos.`
      : "H4 Premium/Discount va H1 swing/FVG joylashuvi bir vaqtda mos emas.",
  };
}

function toTimeframeSummary(timeframe, bars, swings) {
  const last = bars.at(-1);
  const bias = classifyBias(swings);
  return {
    bias,
    close: last.close,
    closeTime: new Date(last.closeTime).toISOString(),
    swingHigh: swings.highs.at(-1)?.price ?? null,
    swingLow: swings.lows.at(-1)?.price ?? null,
    break: structureBreak(bars, swings, bias),
  };
}

export function analyzeAsset({ asset, label, source, series, execution, account, now = Date.now() }) {
  const missingFrames = REQUIRED_TIMEFRAMES.filter((timeframe) => !series?.[timeframe]?.bars?.length);
  if (missingFrames.length) {
    return emptyResult({ asset, label, source, series, reason: `Timeframe yetishmaydi: ${missingFrames.join(", ")}.`, dataQuality: "Yetarli emas", quality: "Baholab bo'lmaydi" });
  }

  const qualityErrors = [];
  for (const timeframe of REQUIRED_TIMEFRAMES) {
    const current = series[timeframe];
    const validation = validateSeries(current.bars, { intervalMs: current.intervalMs, market: asset });
    for (const error of validation.errors) qualityErrors.push(`${timeframe}: ${error}`);
  }
  const stale = freshnessIssues(series, now);
  if (qualityErrors.length || stale.length) {
    return emptyResult({
      asset,
      label,
      source,
      series,
      reason: [...qualityErrors, ...stale].slice(0, 4).join(" "),
      dataQuality: qualityErrors.length ? "Yetarli emas" : "Qisman",
      quality: "Baholab bo'lmaydi",
    });
  }

  const swings = Object.fromEntries(REQUIRED_TIMEFRAMES.map((timeframe) => [timeframe, findSwings(series[timeframe].bars, 2)]));
  const timeframes = Object.fromEntries(REQUIRED_TIMEFRAMES.map((timeframe) => [
    timeframe,
    toTimeframeSummary(timeframe, series[timeframe].bars, swings[timeframe]),
  ]));
  const indicators = calculateIndicators(series.H1.bars);
  const h1Fvgs = findFvgs(series.H1.bars);
  const h4Fvgs = findFvgs(series.H4.bars);
  const m15Bars = series.M15.bars;
  const latestM15 = m15Bars.at(-1);
  const previousM15 = m15Bars.at(-2);
  const lastClose = latestM15.close;
  const d1Bias = timeframes.D1.bias;
  const h4Bias = timeframes.H4.bias;
  const h1Bias = timeframes.H1.bias;
  const base = {
    asset,
    label,
    source,
    checkedAt: new Date(now).toISOString(),
    decision: "NO TRADE",
    dataQuality: getMissingExecutionFields(execution).length ? "Qisman" : "Yetarli",
    quality: "Past",
    lastClose,
    lastCandleAt: new Date(latestM15.closeTime).toISOString(),
    timeframes,
    indicators,
    structure: { swingRule: "N=2; faqat o'ng tomonda ikki sham yopilgandan keyin tasdiqlanadi." },
    location: null,
    trigger: null,
    levels: { entry: null, sl: null, tp1: null, tp2: null, tp3: null },
    rr: [],
    positionSize: null,
    reasons: [],
    evidence: [],
    alternative: "D1/H4 yo'nalishi qarama-qarshi tomonga yopilish bilan almashsa, joriy ssenariy qayta baholanadi.",
    invalidation: "Strukturaviy stop faqat tasdiqlangan M15 swing buzilganda aniqlanadi.",
    liquidity: {
      tolerance: "EQH/EQL: timeframe ATR(14) ning 0.1 qismi.",
      sweep: latestSweep(m15Bars, swings.M15),
      eqh: equalLevels(swings.H1, indicators.atr14, "highs"),
      eql: equalLevels(swings.H1, indicators.atr14, "lows"),
    },
    fvg: {
      H1: h1Fvgs.filter((zone) => zone.state !== "filled").at(-1) ?? null,
      H4: h4Fvgs.filter((zone) => zone.state !== "filled").at(-1) ?? null,
    },
    premiumDiscount: null,
    volumeType: asset === "BTCUSDT" ? "Binance Spot savdo hajmi; mustaqil signal sifatida ishlatilmaydi." : "Twelve Data volume manbasi birja hajmiga teng deb olinmaydi; signalga qo'shilmaydi.",
  };

  const direction = d1Bias === "bullish" ? "BUY" : d1Bias === "bearish" ? "SELL" : null;
  if (!direction) {
    base.reasons.push("D1 swinglar HH/HL yoki LH/LL ketma-ketligini tasdiqlamadi; global bias neytral.");
    return base;
  }
  if (h4Bias !== d1Bias) {
    base.reasons.push(`D1 ${d1Bias}, H4 ${h4Bias}; yuqori TF ziddiyati sabab savdo yo'q.`);
    base.alternative = "D1 va H4 bir yo'nalishda tasdiqlangan swinglar ketma-ketligini ko'rsatmaguncha kutish.";
    return base;
  }
  if (h1Bias !== d1Bias) {
    base.reasons.push(`D1/H4 ${d1Bias}, H1 ${h1Bias}; setup TF yuqori TF bilan mos emas.`);
    return base;
  }

  const range = rangeFromSwings(swings.H4);
  const priorPrice = previousM15.close;
  const location = setupLocation(direction, priorPrice, range, swings.H1, indicators.atr14, h1Fvgs);
  base.location = location;
  base.premiumDiscount = range ? { high: range.high, low: range.low, eq: range.eq, zone: location.side } : null;
  if (!location.ok) {
    base.reasons.push(location.reason);
    return base;
  }

  const triggerSwings = swings.M15;
  const triggerLevel = direction === "BUY" ? triggerSwings.highs.at(-1) : triggerSwings.lows.at(-1);
  if (!triggerLevel) {
    base.reasons.push("M15 trigger uchun N=2 bilan tasdiqlangan swing yo'q.");
    return base;
  }
  const triggered = direction === "BUY"
    ? previousM15.close <= triggerLevel.price && latestM15.close > triggerLevel.price
    : previousM15.close >= triggerLevel.price && latestM15.close < triggerLevel.price;
  base.trigger = {
    confirmed: triggered,
    type: "Yopilgan M15 shamda swing darajasi orqali BOS",
    level: triggerLevel.price,
    close: latestM15.close,
    closedAt: new Date(latestM15.closeTime).toISOString(),
  };
  base.evidence = [
    `D1/H4/H1 market structure ${d1Bias}; swinglar N=2 bilan tasdiqlangan.`,
    `M15 oldingi close ${priorPrice}; H4 ${location.side}, H1 swing/FVG joylashuvi mos.`,
    triggered ? `Yopilgan M15 close ${lastClose} swing ${triggerLevel.price} darajasidan ${direction === "BUY" ? "yuqorida" : "pastda"}.` : `Trigger kutilmoqda: M15 sham ${direction === "BUY" ? "yopilishi" : "yopilishi"} ${triggerLevel.price} darajasini ${direction === "BUY" ? "yuqoriga" : "pastga"} kesib o'tishi kerak.`,
  ];

  const spec = execution;
  const missingCosts = getMissingExecutionFields(spec);
  if (missingCosts.length) {
    base.dataQuality = "Qisman";
    base.reasons.push(`Broker xarajati yoki kontrakt spetsifikatsiyasi yetishmaydi: ${missingCosts.join(", ")}. Sof R:R va hajm tasdiqlanmaydi.`);
    base.alternative = "Spred, komissiya, slippage, tick va kontrakt ma'lumotlari tasdiqlangandan keyingina ssenariy qayta tekshiriladi.";
    return base;
  }

  if (!triggered) {
    base.decision = "WAIT";
    base.quality = "O'rta";
    base.reasons.push(`Bias va joylashuv mos; ${base.evidence[2]}`);
    base.invalidation = `Kuzatiladigan bekor bo'lish sharti: ${direction === "BUY" ? "H1 demand/swing pastida" : "H1 supply/swing yuqorisida"} yopilish.`;
    return base;
  }

  const tickSize = Number(spec.tickSize);
  const entry = roundToTick(latestM15.close, tickSize, direction === "BUY" ? "up" : "down");
  const stopSwings = direction === "BUY" ? swings.M15.lows : swings.M15.highs;
  const stopSwing = [...stopSwings].reverse().find((swing) => direction === "BUY" ? swing.price < entry : swing.price > entry);
  if (!stopSwing) {
    base.reasons.push("Strukturaviy SL uchun entry ortidagi tasdiqlangan M15 swing topilmadi.");
    return base;
  }
  const stop = roundToTick(stopSwing.price, tickSize, direction === "BUY" ? "down" : "up");
  if (direction === "BUY" ? stop >= entry : stop <= entry) {
    base.reasons.push("Strukturaviy stop entry bilan mantiqiy masofada emas.");
    return base;
  }

  const targets = priceTargets(direction, entry, series, tickSize).map((target) => ({
    ...target,
    price: roundToTick(target.price, tickSize, direction === "BUY" ? "down" : "up"),
  })).filter((target) => direction === "BUY" ? target.price > entry : target.price < entry);
  if (!targets.length) {
    base.reasons.push("Entry yo'nalishida tasdiqlangan H1/H4 swing target aniqlanmadi.");
    return base;
  }

  const cost = Number(spec.roundTripCostPerUnit);
  const rr = targets.map((target) => ({ ...target, ...calculateRR(direction, entry, stop, target.price, cost) }));
  const mainTarget = rr.length >= 2 ? rr[1] : rr[0];
  if (mainTarget.net === null || mainTarget.net < 2) {
    base.rr = rr.map(({ source: targetSource, price, gross, net }) => ({ source: targetSource, price, gross, net }));
    base.reasons.push(`Asosiy maqsaddagi sof R:R ${mainTarget.net?.toFixed(2) ?? "hisoblab bo'lmaydi"}; talab 1:2 ga yetmadi.`);
    return base;
  }

  const stopDistance = Math.abs(entry - stop);
  const size = buildPositionSize({ spec, account, stopDistance, costPerUnit: cost });
  if (size.error) {
    base.rr = rr.map(({ source: targetSource, price, gross, net }) => ({ source: targetSource, price, gross, net }));
    base.reasons.push(size.error);
    return base;
  }

  base.decision = direction;
  base.quality = "Kuchli";
  base.levels = {
    entry,
    sl: stop,
    tp1: rr[0]?.price ?? null,
    tp2: rr[1]?.price ?? null,
    tp3: rr[2]?.price ?? null,
  };
  base.rr = rr.map(({ source: targetSource, price, gross, net }) => ({ source: targetSource, price, gross, net }));
  base.positionSize = size;
  base.reasons.push(`Sof asosiy R:R ${mainTarget.net.toFixed(2)}; round-trip xarajat ${cost} quote birligi / underlying birlik hisobga olindi.`);
  base.evidence[2] = `Yopilgan M15 BOS: close ${lastClose}; trigger swing ${triggerLevel.price}.`;
  base.invalidation = `${direction === "BUY" ? "M15 swing low" : "M15 swing high"} ${stop} strukturaviy stop; undan o'tgan setup bekor.`;
  base.alternative = direction === "BUY"
    ? `H1/D1 bearish CHoCH va M15 close ${stop} dan past bo'lishi long ssenariyni bekor qiladi.`
    : `H1/D1 bullish CHoCH va M15 close ${stop} dan yuqori bo'lishi short ssenariyni bekor qiladi.`;
  return base;
}

export function getMissingExecutionFields(spec) {
  return missingSpecFields(spec);
}