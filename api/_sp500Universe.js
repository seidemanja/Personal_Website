import { kvGet, kvSet } from './_kv.js';

const TICKERS_KEY = 'stocks:sp500:tickers:v1';
const TICKERS_TTL_MS = 7 * 24 * 3600000;
const WIKIPEDIA_URL = 'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies';

function stripTags(value) {
  return (value || '').replace(/<[^>]+>/g, '').trim();
}

async function fetchSp500FromWikipedia() {
  const response = await fetch(WIKIPEDIA_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PersonalStocksApp/1.0)' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Wikipedia returned ${response.status}`);

  const html = await response.text();
  const start = html.indexOf('id="constituents"');
  const end = html.indexOf('</table>', start);
  if (start === -1 || end === -1) throw new Error('Could not find the constituents table');

  const table = html.slice(start, end);
  const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);

  const list = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    if (cells.length < 3) continue;
    // Wikipedia uses "." for class shares (BRK.B); Yahoo Finance uses "-".
    const symbol = stripTags(cells[0]).replace(/\./g, '-');
    const name = stripTags(cells[1]);
    const sector = stripTags(cells[2]);
    if (symbol) list.push({ symbol, name, sector });
  }

  if (list.length < 400) throw new Error(`Only parsed ${list.length} tickers - page format may have changed`);
  return list;
}

export async function getSp500List() {
  const cached = await kvGet(TICKERS_KEY).catch(() => null);
  if (cached?.list?.length && Date.now() - cached.fetchedAt < TICKERS_TTL_MS) {
    return cached.list;
  }

  const list = await fetchSp500FromWikipedia();
  await kvSet(TICKERS_KEY, { list, fetchedAt: Date.now() }).catch(() => {});
  return list;
}
