import YahooFinance from 'yahoo-finance2';
import { requireSession } from './_stocksAuth.js';

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey', 'ripHistorical'],
});

const MAX_RESULTS = 8;
const ALLOWED_TYPES = new Set(['EQUITY', 'ETF']);

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const query = typeof request.query.q === 'string' ? request.query.q.trim() : '';

  if (!query) {
    return response.status(400).json({ error: 'q is required' });
  }

  try {
    const result = await yahooFinance.search(
      query,
      { quotesCount: MAX_RESULTS, newsCount: 0 },
      { validateResult: false },
    );

    const matches = (result?.quotes || [])
      .filter((item) => item.symbol && ALLOWED_TYPES.has(item.quoteType))
      .slice(0, MAX_RESULTS)
      .map((item) => ({
        symbol: item.symbol,
        name: item.shortname || item.longname || item.symbol,
        exchange: item.exchDisp || item.exchange || null,
      }));

    return response.status(200).json({ matches });
  } catch (error) {
    return response.status(502).json({
      error: 'Search failed',
      message: error instanceof Error ? error.message : undefined,
    });
  }
}
