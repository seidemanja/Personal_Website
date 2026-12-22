import { kvGet, kvSet } from './_kv.js';
import { getSp500List } from './_sp500Universe.js';
import { refreshRotationBatch, getFundamentalsCache, getTreasuryYield } from './_sp500Fundamentals.js';
import { searchNews } from './_yahooNews.js';
import { getLatestEarningsRelease } from './_secFilings.js';
import { resolveModel } from '../server/ai/modelConfig.js';

const VALUATIONS_KEY = 'stocks:sp500:valuations:v1';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const OPPORTUNITY_SHORTLIST = 30;
const OVERVALUED_SHORTLIST = 20;
const JUDGE_BATCH_SIZE = 8;

// Leverage means something different for banks/insurers (it's their raw
// material, not a risk sign the way it is for an industrial or retailer), so
// Buffett evaluates financials on different terms - skip the margin/debt
// checks for them rather than applying a non-financial yardstick.
function isFinancial(sector) {
  return sector === 'Financials';
}

// Stage 1: judge every S&P 500 name against fixed bars, not against each
// other. Quality bars are timeless business-economics thresholds (a good
// business doesn't stop being one because the market got expensive).
// Cheapness bars float with the prevailing risk-free rate, the same
// "stocks as equity bonds" framework Buffett has described for decades -
// so what counts as cheap adjusts with the rate environment instead of
// being anchored to any one era's "normal" P/E.
function screenUniverse(fundamentalsMap, treasuryYield) {
  const all = Object.values(fundamentalsMap).filter((f) => f && f.marketCap && f.price);

  return all.map((f) => {
    const fcfYield = f.freeCashflow && f.marketCap ? f.freeCashflow / f.marketCap : null;
    const upside = f.targetMeanPrice && f.price ? (f.targetMeanPrice - f.price) / f.price : null;
    const pe = f.trailingPE > 0 ? f.trailingPE : null;
    const earningsYield = pe ? 1 / pe : null;
    const earningsYieldSpread = earningsYield != null && treasuryYield != null ? earningsYield - treasuryYield : null;
    const fcfYieldSpread = fcfYield != null && treasuryYield != null ? fcfYield - treasuryYield : null;

    const financial = isFinancial(f.sector);
    const roeOk = f.roe != null && f.roe >= 0.15;
    const marginOk = financial || (f.operatingMargin != null && f.operatingMargin >= 0.12);
    const debtOk = financial || f.debtToEquity == null || f.debtToEquity <= 150;
    const qualityPass = roeOk && marginOk && debtOk;

    const valuePass =
      (earningsYieldSpread != null && earningsYieldSpread >= 0.03) ||
      (fcfYieldSpread != null && fcfYieldSpread >= 0.01) ||
      (upside != null && upside >= 0.15);

    const overvaluedPass =
      ((earningsYieldSpread != null && earningsYieldSpread <= -0.02) || (pe != null && pe >= 50)) &&
      fcfYield != null &&
      fcfYield <= 0.02;

    return {
      ...f,
      fcfYield,
      upside,
      earningsYield,
      earningsYieldSpread,
      qualityPass,
      opportunityPass: qualityPass && valuePass,
      overvaluedPass,
    };
  });
}

function buildShortlists(screened) {
  const opportunities = screened
    .filter((s) => s.opportunityPass)
    .sort((a, b) => (b.upside ?? 0) - (a.upside ?? 0))
    .slice(0, OPPORTUNITY_SHORTLIST);

  const overvalued = screened
    .filter((s) => s.overvaluedPass)
    .sort((a, b) => (a.earningsYieldSpread ?? 0) - (b.earningsYieldSpread ?? 0))
    .slice(0, OVERVALUED_SHORTLIST);

  return { opportunities, overvalued };
}

function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}

// Fetches both general recent news and news specifically about the latest
// earnings report for each symbol - a headline P/E or ROE can look better
// (or worse) than the core business really is because of a one-time item
// (an asset sale, a legal settlement, a mark-to-market gain on an equity
// stake, etc.), and that's usually only visible in earnings-report coverage,
// not in the fundamentals numbers themselves.
async function fetchNewsForSymbols(symbols) {
  const settled = await Promise.allSettled(
    symbols.flatMap((s) => [searchNews(s, 4), searchNews(`${s} earnings report`, 4)]),
  );

  const map = {};
  symbols.forEach((symbol, i) => {
    const general = settled[i * 2].status === 'fulfilled' ? settled[i * 2].value : [];
    const earnings = settled[i * 2 + 1].status === 'fulfilled' ? settled[i * 2 + 1].value : [];

    const seen = new Set();
    const merged = [...earnings, ...general].filter((article) => {
      if (seen.has(article.link)) return false;
      seen.add(article.link);
      return true;
    });

    map[symbol] = merged.slice(0, 5);
  });
  return map;
}

// The company's own official earnings-release exhibit from its most recent
// 8-K (SEC item 2.02), fetched directly from SEC EDGAR - tied to the exact
// right company with no ambiguity, and in the company's own words, which is
// exactly where a one-time item or a GAAP-vs-adjusted distinction actually
// gets explained. Falls back to null (news alone) on any failure - a missing
// filing shouldn't block judging the candidate.
// SEC's fair-use policy asks for no more than ~10 requests/second - each
// candidate needs 2 SEC requests, so a small worker pool (not one burst of
// ~50-100 simultaneous requests) keeps this comfortably within that.
const SEC_CONCURRENCY = 4;

async function fetchEarningsReleases(symbols) {
  const map = {};
  let index = 0;

  async function worker() {
    while (index < symbols.length) {
      const symbol = symbols[index++];
      try {
        map[symbol] = await getLatestEarningsRelease(symbol);
      } catch {
        map[symbol] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: SEC_CONCURRENCY }, worker));
  return map;
}

function formatPct(value) {
  return value == null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function describeCandidate(c, newsMap, earningsMap) {
  const news = (newsMap[c.symbol] || []).map((a) => `"${a.title}"`).join('; ') || 'none found';
  const release = earningsMap?.[c.symbol];
  return [
    `${c.symbol} (${c.name}, ${c.sector || 'Unknown sector'})`,
    `Price $${c.price?.toFixed(2)}, analyst target $${c.targetMeanPrice?.toFixed(2) ?? 'n/a'} (${formatPct(c.upside)} implied upside)`,
    `Trailing P/E ${c.trailingPE?.toFixed(1) ?? 'n/a'} (earnings yield ${formatPct(c.earningsYield)}, ${formatPct(c.earningsYieldSpread)} vs. the 10-year Treasury), forward P/E ${c.forwardPE?.toFixed(1) ?? 'n/a'}, P/B ${c.priceToBook?.toFixed(1) ?? 'n/a'}`,
    `ROE ${formatPct(c.roe)}, operating margin ${formatPct(c.operatingMargin)}, debt/equity ${c.debtToEquity?.toFixed(0) ?? 'n/a'}`,
    `Revenue growth ${formatPct(c.revenueGrowth)}, earnings growth ${formatPct(c.earningsGrowth)}, FCF yield ${formatPct(c.fcfYield)}`,
    `Recent headlines: ${news}`,
    release
      ? `Company's own latest earnings release (filed ${release.filedDate}): ${release.excerpt}`
      : `Company's own latest earnings release: not found.`,
  ].join('\n  ');
}

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          symbol: { type: 'string' },
          keep: { type: 'boolean' },
          thesis: { type: 'string' },
        },
        required: ['symbol', 'keep', 'thesis'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
};

async function judgeBatch(candidates, newsMap, earningsMap, mode) {
  const candidateBlock = candidates.map((c) => describeCandidate(c, newsMap, earningsMap)).join('\n\n');

  const instructions =
    mode === 'opportunity'
      ? `You are evaluating stocks the way Warren Buffett and Charlie Munger would: a durable economic moat (pricing power, brand, switching costs, scale), consistently high and stable return on equity, a conservative balance sheet (low debt), predictable (not just high) earnings growth, and - critically - a real margin of safety between the current price and what the business is actually worth, not just a statistically low P/E. "A wonderful company at a fair price beats a fair company at a wonderful price."

Before trusting the fundamentals below at face value, use the company's own latest earnings release (its actual words - the most reliable source for this) and the recent headlines to check whether reported earnings, margins, or growth are distorted by something that isn't the core operating business - a one-time gain or loss, an asset sale, a legal settlement, an acquisition's accounting effects, or a mark-to-market swing on an equity stake the company holds in another business. Buffett has repeatedly told his own shareholders to look past exactly this kind of GAAP noise in Berkshire's own reported earnings - the earnings release itself will often explicitly separate GAAP from adjusted/operating figures, which is exactly the distinction to look for. If a headline P/E or ROE looks better (or worse) than the underlying business really is for this reason, judge the business on what you can tell about its real operating economics instead, and say so in the thesis.

For each candidate below, decide if it is a genuine opportunity Buffett or Munger would actually act on right now, considering both the fundamentals and the recent headlines (which may reveal risks or catalysts the numbers alone don't show). Hold this to their real bar, not a lenient one: they passed on the overwhelming majority of businesses they ever looked at, and have gone years at a time holding cash rather than buying anything, specifically because nothing cleared their bar. It is completely fine, and expected, for you to keep none of these candidates, or only one or two, if that's genuinely what the evidence supports - do not keep something just to have something to show. Keep it only if the moat is real and durable (not just decent margins for now), the quality is genuinely high and consistent (not merely passing a minimum threshold), and the discount to what the business is actually worth is real and substantial - not a technicality. Set keep to false for anything that is merely good, merely cheap-looking, or has any real doubt attached to the moat or the price.

For items you keep, write a 2-4 sentence thesis: what the moat/quality case is, why the price looks attractively below the business's worth, and any risk worth flagging from the recent news. For items you reject, you can still set a brief thesis explaining why, or leave it short.`
      : `You are evaluating stocks the way Warren Buffett and Charlie Munger would, specifically looking for ones that currently look overvalued - priced for perfection, or priced well above what the business's actual quality and growth can justify, considering recent headlines as well as the fundamentals.

Before trusting the fundamentals below at face value, use the company's own latest earnings release and the recent headlines to check whether reported earnings, margins, or growth are flattered by something that isn't the core operating business - a one-time gain, an asset sale, or a mark-to-market swing on an investment the company holds. A stock that looks expensive even on numbers that are themselves inflated by a one-time item is more overvalued than the headline multiple already suggests, not less - note this in the thesis if it applies.

For each candidate below, decide if it genuinely looks overvalued enough to be worth flagging (not just "a bit pricey" - genuinely stretched). Set keep to false if it's merely fairly valued or only mildly rich.

For items you keep, write a 2-4 sentence thesis: why the valuation looks stretched relative to the underlying business, and what would have to be true for the current price to make sense. For items you reject, a brief thesis is fine.`;

  const response = await fetch(OPENAI_RESPONSES_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: resolveModel('fast').model,
      instructions,
      input: candidateBlock,
      stream: false,
      max_output_tokens: 2000,
      text: { format: { type: 'json_schema', name: 'valuation_verdicts', strict: true, schema: JUDGE_SCHEMA } },
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`OpenAI returned ${response.status}: ${errorText.slice(0, 300)}`);
  }

  const data = await response.json();
  const text =
    data.output_text ||
    (data.output || []).flatMap((o) => o.content || []).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  const verdicts = JSON.parse(text)?.verdicts;
  return Array.isArray(verdicts) ? verdicts : [];
}

async function runJudgment(candidates, newsMap, earningsMap, mode) {
  if (!candidates.length) return [];
  const batches = chunk(candidates, JUDGE_BATCH_SIZE);
  const settled = await Promise.allSettled(
    batches.map((batch) => judgeBatch(batch, newsMap, earningsMap, mode)),
  );

  const verdictBySymbol = new Map();
  settled.forEach((r) => {
    if (r.status !== 'fulfilled') return;
    r.value.forEach((v) => verdictBySymbol.set(v.symbol, v));
  });

  return candidates
    .map((c) => {
      const verdict = verdictBySymbol.get(c.symbol);
      if (!verdict?.keep) return null;
      return {
        symbol: c.symbol,
        name: c.name,
        sector: c.sector,
        price: c.price,
        targetMeanPrice: c.targetMeanPrice,
        trailingPE: c.trailingPE,
        roe: c.roe,
        thesis: verdict.thesis,
      };
    })
    .filter(Boolean);
}

export async function rebuildValuations() {
  const universe = await getSp500List();
  const { refreshedCount } = await refreshRotationBatch(universe);
  const [fundamentals, treasuryYield] = await Promise.all([getFundamentalsCache(), getTreasuryYield().catch(() => null)]);
  const screened = screenUniverse(fundamentals, treasuryYield);
  const { opportunities, overvalued } = buildShortlists(screened);

  const allSymbols = [...new Set([...opportunities, ...overvalued].map((c) => c.symbol))];
  const [newsMap, earningsMap] = await Promise.all([
    fetchNewsForSymbols(allSymbols),
    fetchEarningsReleases(allSymbols),
  ]);

  const [finalOpportunities, finalOvervalued] = await Promise.all([
    runJudgment(opportunities, newsMap, earningsMap, 'opportunity'),
    runJudgment(overvalued, newsMap, earningsMap, 'overvalued'),
  ]);

  const result = {
    opportunities: finalOpportunities,
    overvalued: finalOvervalued,
    universeSize: universe.length,
    coveredCount: Object.keys(fundamentals).length,
    refreshedCount,
    treasuryYield,
    generatedAt: Date.now(),
  };

  await kvSet(VALUATIONS_KEY, result);
  return result;
}

export async function getValuations() {
  const cached = await kvGet(VALUATIONS_KEY).catch(() => null);
  return cached || { opportunities: [], overvalued: [], generatedAt: null };
}
