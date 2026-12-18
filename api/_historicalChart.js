import YahooFinance from 'yahoo-finance2';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
const ranges = {
  '5d': { days: 12, interval: '15m' },
  '1mo': { months: 1, interval: '1d' },
  '6mo': { months: 6, interval: '1d' },
  '1y': { years: 1, interval: '1d' },
  '5y': { years: 5, interval: '1wk' },
  '10y': { years: 10, interval: '1wk' },
  max: { interval: '1mo' },
};

export async function fetchHistoricalChart(symbol, range) {
  const config = ranges[range];
  if (!config) throw new Error('Invalid chart range');
  const start = new Date();
  if (config.days) start.setUTCDate(start.getUTCDate() - config.days);
  else if (config.months) start.setUTCMonth(start.getUTCMonth() - config.months);
  else if (config.years) start.setUTCFullYear(start.getUTCFullYear() - config.years);
  else start.setTime(0);

  const chart = await yahooFinance.chart(symbol, {
    period1: start,
    interval: config.interval,
    includePrePost: false,
  }, { validateResult: false });

  const points = (chart.quotes || []).flatMap(q => {
    const t = new Date(q.date).getTime();
    return Number.isFinite(t) && Number.isFinite(q.close) ? [{ t, price: q.close }] : [];
  }).sort((a, b) => a.t - b.t);
  const dayKey = t => new Intl.DateTimeFormat('en-CA', { timeZone: chart.meta?.exchangeTimezoneName || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const lastDays = new Set([...new Set(points.map(p => dayKey(p.t)))].slice(-5));
  return {
    symbol: chart.meta?.symbol || symbol.toUpperCase(),
    range,
    points: range === '5d' ? points.filter(p => lastDays.has(dayKey(p.t))) : points,
  };
}

export function isHistoricalRange(range) {
  return Object.hasOwn(ranges, range);
}
