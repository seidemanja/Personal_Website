import YahooFinance from 'yahoo-finance2';
import { requireSession } from './_stocksAuth.js';

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey', 'ripHistorical'],
});

const MAX_SYMBOLS = 25;

function statusFromMarketState(marketState) {
  switch (marketState) {
    case 'PRE':
      return 'pre-market';
    case 'REGULAR':
      return 'open';
    case 'POST':
    case 'POSTPOST':
      return 'after-hours';
    case 'CLOSED':
    default:
      return 'closed';
  }
}

async function fetchQuote(symbol) {
  const result = await yahooFinance.quoteSummary(
    symbol,
    { modules: ['price', 'summaryDetail', 'calendarEvents'] },
    { validateResult: false },
  );

  const price = result?.price ?? {};
  const summary = result?.summaryDetail ?? {};
  const marketState = price.marketState ?? 'CLOSED';
  const status = statusFromMarketState(marketState);

  let livePrice = price.regularMarketPrice ?? null;
  if (status === 'pre-market' && typeof price.preMarketPrice === 'number') {
    livePrice = price.preMarketPrice;
  } else if (
    status === 'after-hours' &&
    typeof price.postMarketPrice === 'number'
  ) {
    livePrice = price.postMarketPrice;
  }

  // yahoo-finance2's quoteSummary "price" and "summaryDetail" modules return
  // all of these as fractions (0.0043 = 0.43%), not as ready-to-display percents.
  const toPercent = (fraction) =>
    typeof fraction === 'number' ? fraction * 100 : null;

  const earnings = result?.calendarEvents?.earnings;
  const earningsDates = (earnings?.earningsDate || [])
    .map(value => {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return null;
      return date.getUTCHours() === 0 ? date.toISOString().slice(0, 10)
        : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    })
    .filter(Boolean)
    .sort();

  return {
    symbol: symbol.toUpperCase(),
    earningsDates: [...new Set(earningsDates)],
    earningsEstimated: earnings?.isEarningsDateEstimate !== false,
    name: price.longName || price.shortName || symbol.toUpperCase(),
    exchange: price.exchangeName || null,
    currency: price.currency || null,
    marketState,
    status,
    livePrice,
    regularMarketPrice: price.regularMarketPrice ?? null,
    regularMarketChangePercent: toPercent(price.regularMarketChangePercent),
    previousClose:
      summary.previousClose ?? price.regularMarketPreviousClose ?? null,
    preMarketPrice: price.preMarketPrice ?? null,
    preMarketChangePercent: toPercent(price.preMarketChangePercent),
    postMarketPrice: price.postMarketPrice ?? null,
    postMarketChangePercent: toPercent(price.postMarketChangePercent),
    trailingPE: summary.trailingPE ?? null,
    // Use trailing annual cash dividends to avoid treating a special payout
    // as a recurring annual dividend (for example, PGR).
    dividendYieldPercent:
      Number.isFinite(summary.trailingAnnualDividendRate) && summary.trailingAnnualDividendRate >= 0 &&
      Number.isFinite(price.regularMarketPrice) && price.regularMarketPrice > 0
        ? (summary.trailingAnnualDividendRate / price.regularMarketPrice) * 100
        : null,
  };
}

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const rawSymbols =
    typeof request.query.symbols === 'string' ? request.query.symbols : '';
  const symbols = rawSymbols
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, MAX_SYMBOLS);

  if (!symbols.length) {
    return response.status(400).json({ error: 'symbols is required' });
  }

  const settled = await Promise.allSettled(symbols.map(fetchQuote));

  const quotes = settled.map((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      return outcome.value;
    }

    return {
      symbol: symbols[index].toUpperCase(),
      error: true,
      message: 'Not found',
    };
  });

  return response.status(200).json({ quotes });
}
