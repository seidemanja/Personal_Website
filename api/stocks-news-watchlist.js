import { requireSession } from './_stocksAuth.js';
import { searchNews, mergeArticles } from './_yahooNews.js';

const MAX_SYMBOLS = 40;
const NEWS_WINDOW_HOURS = 36;
const MAX_ARTICLES = 25;

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const raw = typeof request.query.symbols === 'string' ? request.query.symbols : '';
  const symbols = [
    ...new Set(
      raw
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ].slice(0, MAX_SYMBOLS);

  if (!symbols.length) {
    return response.status(200).json({ articles: [] });
  }

  const settled = await Promise.allSettled(symbols.map((symbol) => searchNews(symbol, 6)));

  const resultsBySymbol = settled
    .map((outcome, index) =>
      outcome.status === 'fulfilled' ? { symbol: symbols[index], articles: outcome.value } : null,
    )
    .filter(Boolean);

  const articles = mergeArticles(resultsBySymbol, NEWS_WINDOW_HOURS).slice(0, MAX_ARTICLES);
  return response.status(200).json({ articles });
}
