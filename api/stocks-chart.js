import { requireSession } from './_stocksAuth.js';
import { fetchSessionChart } from './_yahooChart.js';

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
    const chart = await fetchSessionChart(symbol);
    return response.status(200).json(chart);
  } catch (error) {
    if (error?.notFound) {
      return response.status(404).json({ error: error.message });
    }
    return response.status(502).json({
      error: 'Could not reach market data provider',
      message: error instanceof Error ? error.message : undefined,
    });
  }
}
