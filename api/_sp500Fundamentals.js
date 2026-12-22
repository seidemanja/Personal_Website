import YahooFinance from 'yahoo-finance2';
import { kvGet, kvSet } from './_kv.js';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });

const FUNDAMENTALS_KEY = 'stocks:sp500:fundamentals:v1';
// The full ~500-name universe refreshes every day (measured at ~25-30s with
// this concurrency, comfortably inside the function's time budget). Each
// fetch fails gracefully per-symbol (see fetchBatch) - if Yahoo ever does
// throttle partway through, whichever symbols failed just keep their
// previous day's cached numbers instead of breaking the run.
const CONCURRENCY = 10;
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

// Fetches fresh fundamentals for the whole universe and merges them into
// the persistent per-symbol cache (a symbol whose fetch fails today just
// keeps yesterday's cached entry, so a partial failure degrades gracefully
// rather than blocking the run).
export async function refreshAllFundamentals(universe) {
  const fetched = await fetchBatch(universe);

  const existing = (await kvGet(FUNDAMENTALS_KEY).catch(() => null)) || {};
  for (const [symbol, data] of fetched) {
    existing[symbol] = data;
  }

  await kvSet(FUNDAMENTALS_KEY, existing);

  return { fundamentals: existing, refreshedCount: fetched.size, batchSize: universe.length };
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

// Short factual description of what the company does (from Yahoo's profile),
// fetched only for the handful of candidates that reach the judgment stage.
export async function getBusinessProfile(symbol) {
  const q = await yahooFinance.quoteSummary(symbol, { modules: ['assetProfile'] }, { validateResult: false });
  const profile = q?.assetProfile;
  if (!profile) return null;
  return {
    industry: profile.industry || null,
    summary: (profile.longBusinessSummary || '').slice(0, 1200) || null,
  };
}
