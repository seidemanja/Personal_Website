import { requireSession } from './_stocksAuth.js';
import { searchNews, mergeArticles } from './_yahooNews.js';

// The three major US indices - stories about broad market drivers (Fed moves,
// jobs reports, inflation data, big index-wide rallies/selloffs) are reliably
// tagged against at least one of these, alongside single-stock headlines big
// enough to move the market.
const MARKET_QUERIES = ['^GSPC', '^DJI', '^IXIC'];
const NEWS_WINDOW_HOURS = 36;
const MAX_MARKET_ARTICLES = 12;
const MAX_WATCHLIST_SYMBOLS = 40;
const MAX_WATCHLIST_ARTICLES = 25;

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  if (request.query.global) {
    try {
      const settled = await Promise.allSettled(
        MARKET_QUERIES.map((query) => searchNews(query, 12)),
      );

      const resultsBySymbol = settled
        .map((outcome, index) =>
          outcome.status === 'fulfilled'
            ? { symbol: MARKET_QUERIES[index], articles: outcome.value }
            : null,
        )
        .filter(Boolean);

      const articles = mergeArticles(resultsBySymbol, NEWS_WINDOW_HOURS).slice(
        0,
        MAX_MARKET_ARTICLES,
      );
      return response.status(200).json({ articles });
    } catch (error) {
      return response.status(502).json({
        error: 'Could not fetch market news',
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  const symbolsRaw = typeof request.query.symbols === 'string' ? request.query.symbols : '';

  if (symbolsRaw) {
    const symbols = [
      ...new Set(
        symbolsRaw
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      ),
    ].slice(0, MAX_WATCHLIST_SYMBOLS);

    if (!symbols.length) {
      return response.status(200).json({ articles: [] });
    }

    const settled = await Promise.allSettled(symbols.map((symbol) => searchNews(symbol, 6)));

    const resultsBySymbol = settled
      .map((outcome, index) =>
        outcome.status === 'fulfilled'
          ? { symbol: symbols[index], articles: outcome.value }
          : null,
      )
      .filter(Boolean);

    const articles = mergeArticles(resultsBySymbol, NEWS_WINDOW_HOURS).slice(
      0,
      MAX_WATCHLIST_ARTICLES,
    );
    return response.status(200).json({ articles });
  }

  const symbol =
    typeof request.query.symbol === 'string' ? request.query.symbol.trim() : '';

  if (!symbol) {
    return response.status(400).json({ error: 'symbol, symbols, or global is required' });
  }

  try {
    const articles = await searchNews(symbol, 8);
    const filtered = mergeArticles([{ symbol: null, articles }], NEWS_WINDOW_HOURS);
    return response.status(200).json({ articles: filtered });
  } catch (error) {
    return response.status(502).json({
      error: 'Could not fetch news',
      message: error instanceof Error ? error.message : undefined,
    });
  }
}
