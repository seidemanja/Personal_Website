import { requireSession } from './_stocksAuth.js';

const HOSTS = ['query2.finance.yahoo.com', 'query1.finance.yahoo.com'];
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function classifySession(timestampSeconds, periods) {
  if (
    periods.pre &&
    timestampSeconds >= periods.pre.start &&
    timestampSeconds < periods.pre.end
  ) {
    return 'pre';
  }

  if (
    periods.post &&
    timestampSeconds >= periods.post.start &&
    timestampSeconds < periods.post.end
  ) {
    return 'post';
  }

  return 'regular';
}

async function fetchChartFromHost(host, symbol) {
  const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
    symbol,
  )}?range=1d&interval=5m&includePrePost=true`;

  const upstream = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
  });

  if (!upstream.ok) {
    throw new Error(`Upstream status ${upstream.status}`);
  }

  return upstream.json();
}

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const symbol =
    typeof request.query.symbol === 'string' ? request.query.symbol.trim() : '';

  if (!symbol) {
    return response.status(400).json({ error: 'symbol is required' });
  }

  let payload = null;
  let lastError = null;

  for (const host of HOSTS) {
    try {
      // eslint-disable-next-line no-await-in-loop
      payload = await fetchChartFromHost(host, symbol);
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!payload) {
    return response.status(502).json({
      error: 'Could not reach market data provider',
      message: lastError instanceof Error ? lastError.message : undefined,
    });
  }

  const result = payload?.chart?.result?.[0];

  if (!result) {
    const message = payload?.chart?.error?.description || 'Symbol not found';
    return response.status(404).json({ error: message });
  }

  const meta = result.meta || {};
  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const periods = {
    pre: meta.currentTradingPeriod?.pre || null,
    post: meta.currentTradingPeriod?.post || null,
  };

  const points = [];
  for (let index = 0; index < timestamps.length; index += 1) {
    const price = closes[index];
    if (typeof price !== 'number') {
      continue;
    }

    points.push({
      t: timestamps[index] * 1000,
      price,
      session: classifySession(timestamps[index], periods),
    });
  }

  return response.status(200).json({
    symbol: meta.symbol || symbol.toUpperCase(),
    previousClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
    sessionBounds: {
      pre: periods.pre
        ? { start: periods.pre.start * 1000, end: periods.pre.end * 1000 }
        : null,
      regular: meta.currentTradingPeriod?.regular
        ? {
            start: meta.currentTradingPeriod.regular.start * 1000,
            end: meta.currentTradingPeriod.regular.end * 1000,
          }
        : null,
      post: periods.post
        ? { start: periods.post.start * 1000, end: periods.post.end * 1000 }
        : null,
    },
    points,
  });
}
