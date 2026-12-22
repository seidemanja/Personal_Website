import { kvGet, kvSet } from './_kv.js';

// SEC asks every API client for a descriptive User-Agent identifying the
// app - this is their own documented fair-use requirement, not a bypass.
const SEC_USER_AGENT = 'PersonalStocksApp admin@seidemanphd.com';
const TICKER_MAP_KEY = 'stocks:sec:tickerCikMap:v1';
const TICKER_MAP_TTL_MS = 30 * 24 * 3600000; // CIK assignments essentially never change
const EXCERPT_MAX_CHARS = 4000;

// SEC asks automated clients to stay under ~10 requests/second and answers
// 429 when they don't - back off and retry rather than failing the company.
async function secFetch(url) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, {
      headers: { 'User-Agent': SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate' },
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) return response;
    lastStatus = response.status;
    if (response.status !== 429 && response.status < 500) break;
    await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
  }
  throw new Error(`SEC returned ${lastStatus} for ${url}`);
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

let tickerMapPromise = null;

// One shared lookup per process, so a burst of parallel callers makes a single
// request for the ticker list instead of one each.
function getTickerToCikMap() {
  if (!tickerMapPromise) {
    tickerMapPromise = (async () => {
      const cached = await kvGet(TICKER_MAP_KEY).catch(() => null);
      if (cached?.map && Date.now() - cached.fetchedAt < TICKER_MAP_TTL_MS) return cached.map;
      const map = await fetchTickerToCikMap();
      await kvSet(TICKER_MAP_KEY, { map, fetchedAt: Date.now() }).catch(() => {});
      return map;
    })().catch((error) => {
      tickerMapPromise = null;
      throw error;
    });
  }
  return tickerMapPromise;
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
    // Earlier tags win; later tags only fill fiscal years the earlier ones
    // lack (companies change which tag they use, e.g. when an accounting
    // standard is adopted, and one tag alone then stops years short of today).
    for (const [end, v] of Object.entries(byEnd)) {
      if (!(end in best)) best[end] = v.val;
    }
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
    const sh = shares[end];
    return {
      year: end.slice(0, 4),
      bookValuePerShare: eq > 0 && sh > 0 ? eq / sh : null,
      netIncome: ni,
      roe: eq > 0 ? ni / eq : null,
      operatingMargin: rev > 0 && opInc != null ? opInc / rev : null,
      ownerEarnings: cash != null ? cash - (capex[end] ?? 0) : null,
      revenue: rev ?? null,
      shares: shares[end] ?? null,
    };
  });

  const bvps = years.filter((y) => y.bookValuePerShare != null);
  const bookValueSpan = bvps.length >= 5 ? Number(bvps[bvps.length - 1].year) - Number(bvps[0].year) : 0;
  const bookValuePerShareCagr =
    bookValueSpan >= 4
      ? Math.pow(bvps[bvps.length - 1].bookValuePerShare / bvps[0].bookValuePerShare, 1 / bookValueSpan) - 1
      : null;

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
    bookValuePerShareCagr: bookValuePerShareCagr != null && Math.abs(bookValuePerShareCagr) < 0.6 ? bookValuePerShareCagr : null,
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
// Insurer statistics
//
// Buffett and Munger judged insurers on underwriting discipline over many
// years - how much it cost to write the business, whether the claim reserves
// proved adequate, how the float (claim reserves) grew - not on one year's
// profit. A company's own combined ratio is in its 10-K text for only a few
// years, so this builds a ten-year view from the tagged statements: loss ratio
// (net claims incurred / premiums earned), all-in cost ratio (all benefits,
// losses and expenses / premiums earned - an approximation that also contains
// small non-underwriting costs, so it runs a little above the company's own
// combined ratio), claim reserves (the float) and, where tagged, prior-year
// reserve development (positive = earlier years' losses came in worse).
// ---------------------------------------------------------------------------

const INSURER_CONCEPTS = {
  premiums: ['PremiumsEarnedNet', 'PremiumsEarnedNetPropertyAndCasualty'],
  claims: ['PolicyholderBenefitsAndClaimsIncurredNet', 'IncurredClaimsPropertyCasualtyLiability'],
  totalCosts: ['BenefitsLossesAndExpenses'],
  reserves: ['LiabilityForClaimsAndClaimsAdjustmentExpense'],
  priorYear: ['SupplementalInformationForPropertyCasualtyInsuranceUnderwritersPriorYearClaimsAndClaimsAdjustmentExpense'],
};

function saneRatio(value) {
  return value != null && Number.isFinite(value) && value > 0.2 && value < 3 ? value : null;
}

function cagr(first, last, years) {
  return first > 0 && last > 0 && years >= 4 ? Math.pow(last / first, 1 / years) - 1 : null;
}

export async function getInsurerHistory(symbol) {
  const cikMap = await getTickerToCikMap();
  const cik = cikMap[symbol];
  if (!cik) return null;
  const data = await (await secFetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)).json();
  const facts = data?.facts;
  if (!facts) return null;

  const premiums = annualSeries(facts, INSURER_CONCEPTS.premiums, { flow: true });
  const claims = annualSeries(facts, INSURER_CONCEPTS.claims, { flow: true });
  const totalCosts = annualSeries(facts, INSURER_CONCEPTS.totalCosts, { flow: true });
  const reserves = annualSeries(facts, INSURER_CONCEPTS.reserves, { flow: false });
  const priorYear = annualSeries(facts, INSURER_CONCEPTS.priorYear, { flow: true });

  const ends = Object.keys(premiums).filter((end) => claims[end] != null).sort().slice(-10);
  if (ends.length < 4) return null;

  const years = ends.map((end) => ({
    year: end.slice(0, 4),
    premiums: premiums[end],
    lossRatio: saneRatio(claims[end] / premiums[end]),
    allInCostRatio: totalCosts[end] != null ? saneRatio(totalCosts[end] / premiums[end]) : null,
    reserves: reserves[end] ?? null,
    priorYearDevelopment: priorYear[end] ?? null,
  }));

  const allIn = years.map((y) => y.allInCostRatio).filter((v) => v != null);
  const losses = years.map((y) => y.lossRatio).filter((v) => v != null);
  const withReserves = years.filter((y) => y.reserves != null);
  const span = Number(years[years.length - 1].year) - Number(years[0].year);
  const reserveSpan = withReserves.length >= 2 ? Number(withReserves[withReserves.length - 1].year) - Number(withReserves[0].year) : 0;

  return {
    firstYear: years[0].year,
    lastYear: years[years.length - 1].year,
    years,
    medianLossRatio: median(losses),
    medianAllInCostRatio: median(allIn),
    bestAllInCostRatio: allIn.length ? Math.min(...allIn) : null,
    worstAllInCostRatio: allIn.length ? Math.max(...allIn) : null,
    yearsAllInOver100: allIn.filter((v) => v > 1).length,
    yearsWithAllIn: allIn.length,
    premiumsCagr: cagr(years[0].premiums, years[years.length - 1].premiums, span),
    reservesCagr: reserveSpan >= 4 ? cagr(withReserves[0].reserves, withReserves[withReserves.length - 1].reserves, reserveSpan) : null,
    developmentYears: years.filter((y) => y.priorYearDevelopment != null).length,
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
const SECTION_CHARS = { business: 25000, risks: 25000, mdna: 40000 };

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

async function findLatestTenK(symbol) {
  const cikMap = await getTickerToCikMap();
  const cik = cikMap[symbol];
  if (!cik) return null;

  const submissions = await (await secFetch(`https://data.sec.gov/submissions/CIK${cik}.json`)).json();
  const recent = submissions?.filings?.recent;
  if (!recent) return null;
  const index = recent.form.findIndex((form) => form === '10-K');
  if (index === -1) return null;

  const accession = recent.accessionNumber[index];
  return {
    accession,
    filedDate: recent.filingDate[index],
    url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, '')}/${recent.primaryDocument[index]}`,
  };
}

export async function getAnnualReport(symbol) {
  const cacheKey = `stocks:sec:10k:v4:${symbol}`;
  const found = await findLatestTenK(symbol);
  if (!found) return null;

  const cached = await kvGet(cacheKey).catch(() => null);
  if (cached?.accession === found.accession && Date.now() - cached.fetchedAt < TENK_TTL_MS) return cached.report;

  const html = await (await secFetch(found.url)).text();
  const text = stripHtml(html);
  const accession = found.accession;
  const recent = { filingDate: [found.filedDate] };
  const index = 0;

  const business = extractSection(text, /item\s*1\s*[.:\-–—]?\s*business/gi, /item\s*1a\s*[.:\-–—]?\s*risk\s*factors/i, SECTION_CHARS.business);
  const risks = extractSection(text, /item\s*1a\s*[.:\-–—]?\s*risk\s*factors/gi, /item\s*1b\s*[.:\-–—]?\s*unresolved|item\s*2\s*[.:\-–—]?\s*properties/i, SECTION_CHARS.risks);
  const mdna = extractSection(
    text,
    /item\s*7\s*[.:\-–—]?\s*management.{0,3}s\s*discussion/gi,
    /item\s*7a\s*[.:\-–—]?\s*quantitative|item\s*8\s*[.:\-–—]?\s*financial\s*statements/i,
    SECTION_CHARS.mdna,
  );

  // Some filings (e.g. Honeywell's) have no standard "Item N" headings, so a
  // section can't always be located. Say so rather than pretend it was read.
  const missing = [
    !business && 'Business (Item 1)',
    !risks && 'Risk Factors (Item 1A)',
    !mdna && "Management's Discussion (Item 7)",
  ].filter(Boolean);
  const report = { filedDate: recent.filingDate[index], business, risks, mdna, missing };
  await kvSet(cacheKey, { accession, fetchedAt: Date.now(), report }).catch(() => {});
  return report;
}

// ---------------------------------------------------------------------------
// Targeted search of the whole 10-K
//
// The excerpts above are only the opening of a few sections. A careful reader
// also goes looking for specific things - what the news says is going on, and
// the standard red flags - wherever in the filing they are discussed.
// ---------------------------------------------------------------------------

export async function getAnnualReportFullText(symbol) {
  const found = await findLatestTenK(symbol);
  if (!found) return null;
  const html = await (await secFetch(found.url)).text();
  return stripHtml(html);
}

export const STANDARD_RED_FLAGS = [
  { topic: 'Legal proceedings and litigation', keywords: ['litigation', 'contingencies', 'lawsuit', 'class action', 'legal proceedings', 'subpoena', 'consent decree', 'civil investigative demand'] },
  { topic: 'Internal controls and restatements', keywords: ['material weakness', 'restatement', 'restated'] },
  { topic: 'Going concern', keywords: ['substantial doubt', 'going concern'] },
  { topic: 'Customer concentration', keywords: ['largest customer', 'one customer', 'accounted for more than 10%', 'accounted for 10%'] },
  { topic: 'Goodwill and asset impairments', keywords: ['goodwill impairment', 'impairment of goodwill', 'impairment charge'] },
  { topic: 'Related-party dealings', keywords: ['related party', 'related-party'] },
];

// The litigation and legal-contingency note buried in the financial statements
// is where real lawsuits, investigations and settlements are described - the
// keyword search finds mentions, but not that note. A case description is
// unmistakable: plaintiffs, defendants, courts, complaints, motions. So score
// stretches of the filing by how densely they use that language and return the
// densest ones (the actual case descriptions, wherever the company put them).
const CASE_TERMS = /\b(plaintiffs?|defendants?|putative|complaints?|motion to dismiss|class action|derivative (?:action|suit|lawsuit|complaint)|district court|court of|subpoena|civil investigative demand|wells notice|settlement|alleg\w+|filed (?:a|an|suit)|attorneys? general)\b/gi;
const LITIGATION_BLOCK = 4500;
const LITIGATION_STEP = 1500;
const LITIGATION_MIN_SCORE = 12;

export function extractLitigationDisclosure(text, { maxBlocks = 2 } = {}) {
  if (!text) return [];
  const blocks = [];
  for (let start = 0; start + 800 < text.length; start += LITIGATION_STEP) {
    const passage = text.slice(start, start + LITIGATION_BLOCK);
    if (looksLikeContents(passage)) continue;
    const score = (passage.match(CASE_TERMS) || []).length;
    if (score >= LITIGATION_MIN_SCORE) blocks.push({ start, score });
  }
  blocks.sort((a, b) => b.score - a.score);
  const chosen = [];
  for (const block of blocks) {
    if (chosen.some((c) => Math.abs(c.start - block.start) < LITIGATION_BLOCK)) continue;
    chosen.push(block);
    if (chosen.length >= maxBlocks) break;
  }
  return chosen.sort((a, b) => a.start - b.start).map((b) => text.slice(b.start, b.start + LITIGATION_BLOCK).trim());
}

const WINDOW = 600;

// A table of contents (or an index of cross-references) mentions every topic
// next to a run of "Item N" entries and page numbers - not real disclosure.
function looksLikeContents(passage) {
  const itemRefs = (passage.match(/\bitem\s*\d+[ab]?\b/gi) || []).length;
  const pageRefs = (passage.match(/\s\d{1,3}\s+(?=[A-Z])/g) || []).length;
  const digits = (passage.match(/\d/g) || []).length;
  // Mostly numbers is a financial table, not prose describing a legal matter.
  return itemRefs >= 3 || pageRefs >= 8 || digits / passage.length > 0.12;
}
const MAX_PASSAGES_PER_TOPIC = 2;
const MAX_TOTAL_CHARS = 18000;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Returns [{ topic, passages: [text, ...] }] for the topics that actually
// appear in the filing; topics with no match are omitted (that absence is
// itself information, so the judge is told which topics were searched).
export function searchAnnualReport(text, topics) {
  if (!text) return [];
  const used = [];
  const results = [];
  let total = 0;

  for (const { topic, keywords } of topics) {
    const passages = [];
    for (const keyword of keywords || []) {
      if (!keyword || keyword.length < 4) continue;
      const pattern = new RegExp(escapeRegex(keyword), 'gi');
      let match;
      let seen = 0;
      while ((match = pattern.exec(text)) && seen < 8 && passages.length < MAX_PASSAGES_PER_TOPIC) {
        seen += 1;
        const start = Math.max(0, match.index - WINDOW);
        const end = Math.min(text.length, match.index + keyword.length + WINDOW);
        if (used.some(([a, b]) => start < b && end > a)) continue;
        if (looksLikeContents(text.slice(start, end))) continue;
        if (total + (end - start) > MAX_TOTAL_CHARS) break;
        used.push([start, end]);
        total += end - start;
        passages.push(text.slice(start, end).trim());
      }
      if (passages.length >= MAX_PASSAGES_PER_TOPIC) break;
    }
    results.push({ topic, passages });
  }
  return results;
}
