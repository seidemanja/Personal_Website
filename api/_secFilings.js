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

// ---------------------------------------------------------------------------
// Multi-year financial history (SEC XBRL "company facts")
//
// Buffett and Munger never judged a business on one trailing-twelve-month
// snapshot - they wanted a long, consistent record (profitable nearly every
// year, high returns on equity year after year, owner earnings that are
// stable and growing, a share count that isn't being diluted). Yahoo's free
// data only gives the latest snapshot, so this reads the company's own
// annual (10-K) figures straight from the SEC.
// ---------------------------------------------------------------------------

const CONCEPTS = {
  netIncome: ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAttributableToParent', 'NetIncomeLossAvailableToCommonStockholdersBasic'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'],
  operatingIncome: ['OperatingIncomeLoss'],
  operatingCashFlow: ['NetCashProvidedByUsedInOperatingActivities'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  dilutedShares: ['WeightedAverageNumberOfDilutedSharesOutstanding'],
};

const DAY_MS = 86400000;

// Annual values keyed by fiscal-period end date. A tag can carry several
// values for one period (restatements, parent-only vs consolidated schedules),
// so keep the largest in magnitude - the consolidated figure.
function annualSeries(facts, tags, { flow, latestFiled = false }) {
  let best = {};
  for (const tag of tags) {
    const units = facts?.['us-gaap']?.[tag]?.units;
    const entries = units?.USD || units?.shares;
    if (!entries) continue;
    const byEnd = {};
    for (const e of entries) {
      if (e.form !== '10-K' || e.fp !== 'FY' || typeof e.val !== 'number') continue;
      if (flow) {
        if (!e.start) continue;
        const days = (new Date(e.end) - new Date(e.start)) / DAY_MS;
        if (days < 330 || days > 380) continue;
      }
      const prior = byEnd[e.end];
      const replace = latestFiled
        ? !prior || e.filed > prior.filed
        : !prior || Math.abs(e.val) > Math.abs(prior.val);
      if (replace) byEnd[e.end] = { val: e.val, filed: e.filed };
    }
    // Prefer the first tag that has data; otherwise fall through to the next.
    const flat = Object.fromEntries(Object.entries(byEnd).map(([end, v]) => [end, v.val]));
    if (Object.keys(flat).length > Object.keys(best).length) best = flat;
    if (Object.keys(best).length >= 5) break;
  }
  return best;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Older filings aren't always restated for stock splits, which shows up as an
// absurd share-count swing - treat anything implausible as unknown rather than
// misreporting a split as dilution.
function sensibleShareChange(before, after) {
  if (!before || !after) return null;
  const change = after / before - 1;
  return change >= -0.6 && change <= 1.0 ? change : null;
}

// Returns a compact record of the company's last ~10 fiscal years, or null if
// the SEC data isn't usable (foreign filers, unusual tagging, too short).
export async function getFinancialHistory(symbol) {
  const cikMap = await getTickerToCikMap();
  const cik = cikMap[symbol];
  if (!cik) return null;

  const data = await (await secFetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)).json();
  const facts = data?.facts;
  if (!facts) return null;

  const netIncome = annualSeries(facts, CONCEPTS.netIncome, { flow: true });
  const equity = annualSeries(facts, CONCEPTS.equity, { flow: false });
  const revenue = annualSeries(facts, CONCEPTS.revenue, { flow: true });
  const operatingIncome = annualSeries(facts, CONCEPTS.operatingIncome, { flow: true });
  const ocf = annualSeries(facts, CONCEPTS.operatingCashFlow, { flow: true });
  const capex = annualSeries(facts, CONCEPTS.capex, { flow: true });
  // Latest-filed value so older years reflect any later stock-split restatement.
  const shares = annualSeries(facts, CONCEPTS.dilutedShares, { flow: true, latestFiled: true });

  const yearEnds = Object.keys(netIncome).sort().slice(-10);
  if (yearEnds.length < 4) return null;

  const years = yearEnds.map((end) => {
    const ni = netIncome[end];
    const eq = equity[end];
    const rev = revenue[end];
    const opInc = operatingIncome[end];
    const cash = ocf[end];
    return {
      year: end.slice(0, 4),
      netIncome: ni,
      roe: eq > 0 ? ni / eq : null,
      operatingMargin: rev > 0 && opInc != null ? opInc / rev : null,
      ownerEarnings: cash != null ? cash - (capex[end] ?? 0) : null,
      revenue: rev ?? null,
      shares: shares[end] ?? null,
    };
  });

  const profitableYears = years.filter((y) => y.netIncome > 0).length;
  const roes = years.map((y) => y.roe).filter((v) => v != null);
  const margins = years.map((y) => y.operatingMargin).filter((v) => v != null);
  const ownerEarnings = years.map((y) => y.ownerEarnings).filter((v) => v != null);
  const recentNetIncome = years.slice(-5).map((y) => y.netIncome);
  const recentOwnerEarnings = years.slice(-5).map((y) => y.ownerEarnings).filter((v) => v != null);

  const firstShares = years.find((y) => y.shares)?.shares;
  const lastShares = [...years].reverse().find((y) => y.shares)?.shares;
  const fiveBackShares = years.length >= 6 ? years[years.length - 6].shares : null;

  return {
    yearCount: years.length,
    firstYear: years[0].year,
    lastYear: years[years.length - 1].year,
    latestNetIncome: years[years.length - 1].netIncome,
    profitableYears,
    medianRoe: median(roes),
    minRoe: roes.length ? Math.min(...roes) : null,
    medianOperatingMargin: median(margins),
    minOperatingMargin: margins.length ? Math.min(...margins) : null,
    maxOperatingMargin: margins.length ? Math.max(...margins) : null,
    normalizedNetIncome: median(recentNetIncome),
    normalizedOwnerEarnings: recentOwnerEarnings.length >= 3 ? median(recentOwnerEarnings) : null,
    ownerEarningsPositiveYears: ownerEarnings.filter((v) => v > 0).length,
    ownerEarningsYears: ownerEarnings.length,
    revenueFirst: years[0].revenue,
    revenueLast: years[years.length - 1].revenue,
    shareChangeFiveYear: sensibleShareChange(fiveBackShares, lastShares),
    shareChangeFull: sensibleShareChange(firstShares, lastShares),
    series: years.map((y) => ({
      year: y.year,
      ni: y.netIncome,
      roe: y.roe,
      om: y.operatingMargin,
      oe: y.ownerEarnings,
    })),
  };
}

// ---------------------------------------------------------------------------
// The annual report (10-K)
//
// Buffett and Munger read annual reports - the company's and its competitors' -
// rather than relying on summaries. This pulls the sections that matter most
// for judging a business from the company's latest 10-K: what it does (Item 1),
// what could go wrong (Item 1A), and management's own account of the results
// and capital allocation (Item 7).
// ---------------------------------------------------------------------------

const TENK_TTL_MS = 120 * 24 * 3600000;
const SECTION_CHARS = { business: 7000, risks: 6000, mdna: 7000 };

// Finds the section between a start and end heading. A 10-K mentions each item
// heading twice (table of contents, then the real section), so take the
// start/end pair that encloses the most text.
function isRealHeading(text, match) {
  const before = text.slice(Math.max(0, match.index - 20), match.index).toLowerCase();
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 3);
  // A cross-reference reads like: see "Item 1A. Risk Factors" of this report.
  if (/[“"'‘]\s*$/.test(before) || /\b(see|in|under|and|to|of)\s*$/.test(before)) return false;
  if (/^\s*[”"’']/.test(after)) return false;
  return true;
}

function extractSection(text, startPattern, endPattern, maxChars) {
  const flags = startPattern.flags.includes('g') ? startPattern.flags : startPattern.flags + 'g';
  const starts = [...text.matchAll(new RegExp(startPattern.source, flags))].filter((m) => isRealHeading(text, m));
  const ends = [...text.matchAll(new RegExp(endPattern.source, 'gi'))].filter((m) => isRealHeading(text, m));
  let best = null;
  starts.forEach((start, i) => {
    const end = ends.find((e) => e.index > start.index + 20);
    // A start with another start before its end is a table-of-contents entry
    // (or a repeated heading) - the real heading is the one closest to its end.
    const nextStart = starts[i + 1];
    if (end && nextStart && nextStart.index < end.index) return;
    const length = end ? end.index - start.index : Math.min(text.length - start.index, 40000);
    if (!best || length > best.length) best = { start: start.index, length };
  });
  if (!best || best.length < 800) return null;
  return text.slice(best.start, best.start + Math.min(best.length, maxChars)).trim();
}

export async function getAnnualReport(symbol) {
  const cacheKey = `stocks:sec:10k:v2:${symbol}`;
  const cikMap = await getTickerToCikMap();
  const cik = cikMap[symbol];
  if (!cik) return null;

  const submissions = await (await secFetch(`https://data.sec.gov/submissions/CIK${cik}.json`)).json();
  const recent = submissions?.filings?.recent;
  if (!recent) return null;
  const index = recent.form.findIndex((form) => form === '10-K');
  if (index === -1) return null;

  const accession = recent.accessionNumber[index];
  const cached = await kvGet(cacheKey).catch(() => null);
  if (cached?.accession === accession && Date.now() - cached.fetchedAt < TENK_TTL_MS) return cached.report;

  const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, '')}/${recent.primaryDocument[index]}`;
  const html = await (await secFetch(url)).text();
  const text = stripHtml(html);

  const business = extractSection(text, /item\s*1\s*[.:\-–—]?\s*business/gi, /item\s*1a\s*[.:\-–—]?\s*risk\s*factors/i, SECTION_CHARS.business);
  const risks = extractSection(text, /item\s*1a\s*[.:\-–—]?\s*risk\s*factors/gi, /item\s*1b\s*[.:\-–—]?\s*unresolved|item\s*2\s*[.:\-–—]?\s*properties/i, SECTION_CHARS.risks);
  const mdna = extractSection(
    text,
    /item\s*7\s*[.:\-–—]?\s*management.{0,3}s\s*discussion/gi,
    /item\s*7a\s*[.:\-–—]?\s*quantitative|item\s*8\s*[.:\-–—]?\s*financial\s*statements/i,
    SECTION_CHARS.mdna,
  );

  if (!business && !risks && !mdna) return null;
  const report = { filedDate: recent.filingDate[index], business, risks, mdna };
  await kvSet(cacheKey, { accession, fetchedAt: Date.now(), report }).catch(() => {});
  return report;
}
