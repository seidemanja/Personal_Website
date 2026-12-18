import YahooFinance from 'yahoo-finance2';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
const HOSTS = ['query2.finance.yahoo.com', 'query1.finance.yahoo.com'];
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function fetchChartPayload(symbol) {
  let lastError;
  for (const host of HOSTS) {
    try {
      const url = 'https://' + host + '/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=5d&interval=5m&includePrePost=true';
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error('Upstream status ' + response.status);
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  const error = new Error('Could not reach market data provider');
  error.cause = lastError;
  throw error;
}

// Yahoo supplies one array of session intervals per trading day.
export function parseSessionChart(result, symbol, now = Date.now()) {
  const meta = result.meta || {};
  const periods = meta.tradingPeriods || {};
  const intervals = [];
  for (const session of ['pre', 'regular', 'post']) {
    for (const day of periods[session] || []) {
      for (const period of Array.isArray(day) ? day : [day]) {
        if (Number.isFinite(period?.start) && Number.isFinite(period?.end)) {
          intervals.push({ ...period, session, day: new Date(period.start * 1000).toISOString().slice(0, 10) });
        }
      }
    }
  }
  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const points = [];
  const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: meta.exchangeTimezoneName || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i];
    const price = closes[i];
    if (!Number.isFinite(ts) || !Number.isFinite(price) || ts * 1000 > now) continue;
    const window = intervals.find(p => ts >= p.start && ts < p.end);
    if (intervals.length && !window) continue;
    points.push({ t: ts * 1000, price, session: window?.session || 'regular', day: window?.day || dateFormatter.format(new Date(ts * 1000)) });
  }
  const days = [...new Set(points.map(p => p.day))].sort().slice(-2);
  const recent = points.filter(p => days.includes(p.day)).sort((a,b) => a.t - b.t);
  const lastDay = days.at(-1);
  const priorRegular = recent.filter(p => p.day !== lastDay && p.session === 'regular').at(-1);
  const previousClose = meta.previousClose ?? meta.regularMarketPreviousClose ?? priorRegular?.price ?? null;
  const active = intervals.find(p => now / 1000 >= p.start && now / 1000 < p.end);
  const status = active?.session === 'pre' ? 'pre-market' : active?.session === 'post' ? 'after-hours' : active?.session === 'regular' ? 'open' : 'closed';
  return { symbol: meta.symbol || symbol.toUpperCase(), previousClose, currentStatus: status, points: recent };
}

export async function fetchSessionChart(symbol) {
  let result;
  try {
    const payload = await fetchChartPayload(symbol);
    result = payload?.chart?.result?.[0];
  } catch {
    // The library can obtain Yahoo's authenticated response when public chart
    // requests are rate limited.
    const chart = await yahooFinance.chart(symbol, {
      period1: new Date(Date.now() - 7 * 86400000),
      interval: '5m',
      includePrePost: true,
    }, { validateResult: false });
    const periods = {};
    for (const [session, days] of Object.entries(chart.meta?.tradingPeriods || {})) {
      periods[session] = days.map(day => (Array.isArray(day) ? day : [day]).map(p => ({
        start: new Date(p.start).getTime() / 1000,
        end: new Date(p.end).getTime() / 1000,
      })));
    }
    const quotes = chart.quotes || [];
    result = {
      meta: { ...chart.meta, tradingPeriods: periods },
      timestamp: quotes.map(q => new Date(q.date).getTime() / 1000),
      indicators: { quote: [{ close: quotes.map(q => q.close) }] },
    };
  }
  if (!result) {
    const error = new Error(payload?.chart?.error?.description || 'Symbol not found');
    error.notFound = true;
    throw error;
  }
  return parseSessionChart(result, symbol);
}
