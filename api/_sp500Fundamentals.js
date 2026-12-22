import YahooFinance from 'yahoo-finance2';
import { kvGet, kvSet } from './_kv.js';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });

const FUNDAMENTALS_KEY = 'stocks:sp500:fundamentals:v1';
const ROTATION_KEY = 'stocks:sp500:rotation:v1';
// ~500 names / 75 per day keeps every name refreshed at least weekly, which
// is plenty for fundamentals that don't meaningfully change day to day -
// and keeps each cron run's Yahoo traffic modest enough to avoid rate limits.
const BATCH_SIZE = 75;
const CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 6000;

async function fetchOne(symbol, sector, name) {
  const q = await yahooFinance.quoteSummary(
    symbol,
    { modules: ['summaryDetail', 'defaultKeyStatistics', 'financialData', 'price'] },
    { validateResult: false },
  );

  return {
    symbol,
    sector,
    // Trust the Wikipedia-sourced name over Yahoo's - Yahoo's own name field
    // has been observed stale/wrong for at least one real ticker (single-letter
    // symbol "P" / Phillips 66 came back labeled "Everpure, Inc."), even though
    // its price and market cap for that case looked like the right company.
    name: name || q.price?.longName || q.price?.shortName || symbol,
    price: q.financialData?.currentPrice ?? q.price?.regularMarketPrice ?? null,
    targetMeanPrice: q.financialData?.targetMeanPrice ?? null,
    trailingPE: q.summaryDetail?.trailingPE ?? null,
    forwardPE: q.summaryDetail?.forwardPE ?? null,
    priceToBook: q.defaultKeyStatistics?.priceToBook ?? null,
    roe: q.financialData?.returnOnEquity ?? null,
    debtToEquity: q.financialData?.debtToEquity ?? null,
    operatingMargin: q.financialData?.operatingMargins ?? null,
    profitMargin: q.financialData?.profitMargins ?? null,
    revenueGrowth: q.financialData?.revenueGrowth ?? null,
    earningsGrowth: q.financialData?.earningsGrowth ?? null,
    freeCashflow: q.financialData?.freeCashflow ?? null,
    marketCap: q.price?.marketCap ?? null,
    recommendationKey: q.financialData?.recommendationKey ?? null,
    fetchedAt: Date.now(),
  };
}

async function fetchBatch(entries) {
  const results = new Map();
  let index = 0;

  async function worker() {
    while (index < entries.length) {
      const entry = entries[index++];
      try {
        const data = await Promise.race([
          fetchOne(entry.symbol, entry.sector, entry.name),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), FETCH_TIMEOUT_MS)),
        ]);
        results.set(entry.symbol, data);
      } catch {
        // Skip this one for today - it keeps whatever was cached before.
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

// Fetches today's rotating slice of the universe, merges it into the
// persistent per-symbol cache, and advances the rotation cursor.
export async function refreshRotationBatch(universe) {
  const rotation = (await kvGet(ROTATION_KEY).catch(() => null)) || { cursor: 0 };
  const start = rotation.cursor % universe.length;

  const batch = [];
  for (let i = 0; i < BATCH_SIZE && i < universe.length; i++) {
    batch.push(universe[(start + i) % universe.length]);
  }

  const fetched = await fetchBatch(batch);

  const existing = (await kvGet(FUNDAMENTALS_KEY).catch(() => null)) || {};
  for (const [symbol, data] of fetched) {
    existing[symbol] = data;
  }

  await kvSet(FUNDAMENTALS_KEY, existing);
  await kvSet(ROTATION_KEY, { cursor: (start + BATCH_SIZE) % universe.length });

  return { fundamentals: existing, refreshedCount: fetched.size, batchSize: batch.length };
}

export async function getFundamentalsCache() {
  return (await kvGet(FUNDAMENTALS_KEY).catch(() => null)) || {};
}

// The current 10-year Treasury yield, as a fraction (e.g. 0.05 for 5%) -
// used as the risk-free benchmark in the "stocks as equity bonds" framework
// Buffett has described, so valuation bars move with the actual rate
// environment instead of being frozen to one era's "normal" P/E.
export async function getTreasuryYield() {
  const quote = await yahooFinance.quote('^TNX', {}, { validateResult: false });
  const value = quote?.regularMarketPrice;
  return typeof value === 'number' && Number.isFinite(value) ? value / 100 : null;
}
