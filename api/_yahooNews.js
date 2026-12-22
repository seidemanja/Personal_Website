import YahooFinance from 'yahoo-finance2';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });

export function withinHours(publishedAt, hours) {
  if (!publishedAt) return false;
  const published = new Date(publishedAt).getTime();
  if (!Number.isFinite(published)) return false;
  return Date.now() - published <= hours * 60 * 60 * 1000;
}

export async function searchNews(query, count) {
  const result = await yahooFinance.search(
    query,
    { newsCount: count, quotesCount: 0 },
    { validateResult: false },
  );

  return (result?.news || []).map((item) => ({
    uuid: item.uuid,
    title: item.title,
    publisher: item.publisher || null,
    link: item.link,
    publishedAt: item.providerPublishTime || null,
    relatedTickers: item.relatedTickers || [],
  }));
}

function isExcludedNews(article) {
  const title = article.title || '';
  const publisher = article.publisher || '';
  return (
    /motley fool/i.test(publisher) ||
    title.includes('?') ||
    /\b(?:opinion|op-ed|commentary|my take)\b/i.test(title) ||
    /^(?:column|the column):/i.test(title)
  );
}

// Merge several queries' results into one recency-sorted, deduped, time-windowed
// list. Articles that came up for more than one query keep every symbol that
// matched them, in `matchedSymbols`.
export function mergeArticles(resultsBySymbol, windowHours) {
  const bySameKey = new Map();

  resultsBySymbol.forEach(({ symbol, articles }) => {
    articles.forEach((article) => {
      if (!withinHours(article.publishedAt, windowHours) || isExcludedNews(article)) return;
      const key = article.uuid || article.link;
      if (!key) return;

      const existing = bySameKey.get(key);
      if (existing) {
        if (symbol && !existing.matchedSymbols.includes(symbol)) {
          existing.matchedSymbols.push(symbol);
        }
      } else {
        bySameKey.set(key, { ...article, matchedSymbols: symbol ? [symbol] : [] });
      }
    });
  });

  return Array.from(bySameKey.values()).sort(
    (a, b) => new Date(b.publishedAt) - new Date(a.publishedAt),
  );
}

// Yahoo's search treats a bare ticker like "AMP" or "A" as ordinary text, so it
// returns loosely-matching stories about unrelated companies. Search by the
// company's name (and "<ticker> stock"), then keep only articles that Yahoo
// tags with this symbol or whose headline actually names the company.
function distinctiveName(companyName) {
  const cleaned = (companyName || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(inc|corp|corporation|company|co|ltd|plc|holdings|group|the|class [a-c])\b\.?/gi, ' ')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const first = cleaned.split(' ')[0] || '';
  return first.length >= 4 ? first : cleaned;
}

export async function searchSymbolNews(symbol, count, companyName, extraQueries = []) {
  const queries = [`${symbol} stock`, ...extraQueries];
  if (companyName) queries.push(companyName.replace(/\([^)]*\)/g, '').trim());
  const nameNeedle = distinctiveName(companyName).toLowerCase();

  const settled = await Promise.allSettled(queries.map((query) => searchNews(query, count + 6)));
  const seen = new Set();
  const relevant = [];
  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    for (const article of outcome.value) {
      const key = article.uuid || article.link;
      if (!key || seen.has(key)) continue;
      const tagged = (article.relatedTickers || []).includes(symbol);
      const named = nameNeedle.length >= 3 && (article.title || '').toLowerCase().includes(nameNeedle);
      if (!tagged && !named) continue;
      seen.add(key);
      relevant.push(article);
    }
  }
  return relevant
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, count);
}
