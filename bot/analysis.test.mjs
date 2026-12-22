import test from "node:test";
import assert from "node:assert/strict";
import { calculateIndicators, classifyBias, findSwings, getMissingExecutionFields, validateSeries } from "./analysis.mjs";

function makeBars(count = 60) {
  return Array.from({ length: count }, (_, index) => {
    const open = 100 + index * 0.1;
    const close = open + 0.04;
    return {
      timestamp: index * 60_000,
      closeTime: (index + 1) * 60_000,
      open,
      high: close + 0.05,
      low: open - 0.05,
      close,
      volume: 1,
    };
  });
}

test("OHLC validation accepts chronological complete bars", () => {
  const result = validateSeries(makeBars(), { intervalMs: 60_000, market: "BTCUSDT" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test("OHLC validation rejects invalid highs and duplicate timestamps", () => {
  const invalid = makeBars();
  invalid[12].high = invalid[12].open - 1;
  assert.equal(validateSeries(invalid, { intervalMs: 60_000, market: "BTCUSDT" }).ok, false);

  const duplicated = makeBars();
  duplicated[20].timestamp = duplicated[19].timestamp;
  assert.match(validateSeries(duplicated, { intervalMs: 60_000, market: "BTCUSDT" }).errors[0], /dublikat/);
});

test("swing and indicator helpers do not invent unavailable values", () => {
  const bars = makeBars(80);
  const swings = findSwings(bars, 2);
  assert.equal(classifyBias(swings), "neutral");
  const values = calculateIndicators(bars);
  assert.equal(values.ema200, null);
  assert.equal(typeof values.ema20, "number");
  assert.equal(typeof values.atr14, "number");
});

test("signal execution is blocked when broker costs or contract details are missing", () => {
  const missing = getMissingExecutionFields({
    brokerName: "",
    instrumentType: "",
    tickSize: null,
    roundTripCostPerUnit: null,
    contractUnitsPerLot: null,
    lotStep: null,
    minLot: null,
    maxLot: null,
    quoteToAccountRate: null,
  });
  assert.ok(missing.includes("brokerName"));
  assert.ok(missing.includes("roundTripCostPerUnit"));
  assert.ok(missing.includes("contractUnitsPerLot"));
});