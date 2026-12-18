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
