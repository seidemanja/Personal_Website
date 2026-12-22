import { kvGet, kvSet } from './_kv.js';

// SEC asks every API client for a descriptive User-Agent identifying the
// app - this is their own documented fair-use requirement, not a bypass.
const SEC_USER_AGENT = 'PersonalStocksApp admin@seidemanphd.com';
const TICKER_MAP_KEY = 'stocks:sec:tickerCikMap:v1';
const TICKER_MAP_TTL_MS = 30 * 24 * 3600000; // CIK assignments essentially never change
const EXCERPT_MAX_CHARS = 4000;

async function secFetch(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`SEC returned ${response.status} for ${url}`);
  return response;
}

async function fetchTickerToCikMap() {
  const response = await secFetch('https://www.sec.gov/files/company_tickers.json');
  const data = await response.json();
  const map = {};
  for (const entry of Object.values(data)) {
    if (entry?.ticker) map[entry.ticker] = String(entry.cik_str).padStart(10, '0');
  }
  return map;
}

async function getTickerToCikMap() {
  const cached = await kvGet(TICKER_MAP_KEY).catch(() => null);
  if (cached?.map && Date.now() - cached.fetchedAt < TICKER_MAP_TTL_MS) {
    return cached.map;
  }
  const map = await fetchTickerToCikMap();
  await kvSet(TICKER_MAP_KEY, { map, fetchedAt: Date.now() }).catch(() => {});
  return map;
}

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Finds the company's most recent earnings-release 8-K (SEC item 2.02,
// "Results of Operations and Financial Condition") and returns a plain-text
// excerpt of the actual exhibit - the company's own official characterization
// of the quarter, with zero ambiguity about which company it is.
export async function getLatestEarningsRelease(symbol) {
  const cikMap = await getTickerToCikMap();
  const cik = cikMap[symbol];
  if (!cik) return null;

  const submissions = await (await secFetch(`https://data.sec.gov/submissions/CIK${cik}.json`)).json();
  const recent = submissions?.filings?.recent;
  if (!recent) return null;

  let targetIndex = -1;
  for (let i = 0; i < recent.form.length; i++) {
    if (recent.form[i] === '8-K' && (recent.items[i] || '').split(',').includes('2.02')) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return null;

  const accession = recent.accessionNumber[targetIndex].replace(/-/g, '');
  const cikNumeric = String(Number(cik));
  const filedDate = recent.filingDate[targetIndex];

  const fullSubmissionUrl = `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accession}/${recent.accessionNumber[targetIndex]}.txt`;
  const text = await (await secFetch(fullSubmissionUrl)).text();

  const docMatch = text.match(/<TYPE>EX-?99[^\n]*\n[\s\S]*?<TEXT>([\s\S]*?)<\/TEXT>/i);
  if (!docMatch) return null;

  const excerpt = stripHtml(docMatch[1]).slice(0, EXCERPT_MAX_CHARS);
  if (!excerpt) return null;

  return { filedDate, excerpt };
}
