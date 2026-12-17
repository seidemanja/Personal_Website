const HOSTS = ['query2.finance.yahoo.com', 'query1.finance.yahoo.com'];
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function fetchChartFromHost(host, symbol) {
  const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
    symbol,
  )}?range=5d&interval=5m&includePrePost=true`;

  const upstream = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
  });

  if (!upstream.ok) {
    throw new Error(`Upstream status ${upstream.status}`);
  }

  return upstream.json();
}

async function fetchChartPayload(symbol) {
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
    const error = new Error('Could not reach market data provider');
    error.cause = lastError;
    throw error;
  }

  return payload;
}

// The user only ever wants to see: the regular session (always), plus whichever
// extended-hours session is the current/most recently active one - today's
// pre-market while we're in it, today's after-hours while we're in (or just past)
// it, or yesterday's regular+after-hours before today's pre-market has opened.
function pickWindows(today, prevDay, nowSec) {
  if (today.pre && nowSec < today.pre.start) {
    // Before today's pre-market even opens - most recent activity was the last
    // trading day's regular + after-hours session.
    if (prevDay) {
      const windows = [{ ...prevDay.regular, session: 'regular' }];
      if (prevDay.post) windows.push({ ...prevDay.post, session: 'post' });
      return { status: 'closed', windows };
    }
    return { status: 'closed', windows: [{ ...today.regular, session: 'regular' }] };
  }

  if (today.pre && nowSec < today.pre.end) {
    const windows = [];
    if (prevDay) windows.push({ ...prevDay.regular, session: 'regular' });
    windows.push({ ...today.pre, session: 'pre' });
    return { status: 'pre-market', windows };
  }

  if (nowSec < today.regular.end) {
    return { status: 'open', windows: [{ ...today.regular, session: 'regular' }] };
  }

  if (today.post && nowSec < today.post.end) {
    return {
      status: 'after-hours',
      windows: [
        { ...today.regular, session: 'regular' },
        { ...today.post, session: 'post' },
      ],
    };
  }

  // Closed, past today's after-hours - still show today's full session.
  const windows = [{ ...today.regular, session: 'regular' }];
  if (today.post) windows.push({ ...today.post, session: 'post' });
  return { status: 'closed', windows };
}

export async function fetchSessionChart(symbol) {
  const payload = await fetchChartPayload(symbol);
  const result = payload?.chart?.result?.[0];

  if (!result) {
    const error = new Error(payload?.chart?.error?.description || 'Symbol not found');
    error.notFound = true;
    throw error;
  }

  const meta = result.meta || {};
  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const previousClose = meta.chartPreviousClose ?? meta.previousClose ?? null;
  const symbolUpper = meta.symbol || symbol.toUpperCase();

  const regularDays = meta.tradingPeriods?.regular || [];
  const preDays = meta.tradingPeriods?.pre || [];
  const postDays = meta.tradingPeriods?.post || [];
  const dayCount = regularDays.length;

  if (!dayCount) {
    const points = [];
    for (let index = 0; index < timestamps.length; index += 1) {
      const price = closes[index];
      if (typeof price !== 'number') continue;
      points.push({ t: timestamps[index] * 1000, price, session: 'regular' });
    }
    return { symbol: symbolUpper, previousClose, currentStatus: 'open', points };
  }

  const today = {
    pre: preDays[dayCount - 1]?.[0] || null,
    regular: regularDays[dayCount - 1][0],
    post: postDays[dayCount - 1]?.[0] || null,
  };
  const prevIndex = dayCount - 2;
  const prevDay =
    prevIndex >= 0
      ? {
          regular: regularDays[prevIndex][0],
          post: postDays[prevIndex]?.[0] || null,
        }
      : null;

  const nowSec = Date.now() / 1000;
  const { status, windows } = pickWindows(today, prevDay, nowSec);

  const points = [];
  for (let index = 0; index < timestamps.length; index += 1) {
    const price = closes[index];
    if (typeof price !== 'number') continue;
    const ts = timestamps[index];
    const win = windows.find((w) => ts >= w.start && ts < w.end);
    if (!win) continue;
    points.push({ t: ts * 1000, price, session: win.session });
  }

  return { symbol: symbolUpper, previousClose, currentStatus: status, points };
}
