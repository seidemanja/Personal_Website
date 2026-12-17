import { requireSession } from './_stocksAuth.js';
import { searchNews, mergeArticles } from './_yahooNews.js';

const NEWS_WINDOW_HOURS = 36;

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const symbol =
    typeof request.query.symbol === 'string' ? request.query.symbol.trim() : '';

  if (!symbol) {
    return response.status(400).json({ error: 'symbol is required' });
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
