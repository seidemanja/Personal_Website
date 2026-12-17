import { requireSession } from './_stocksAuth.js';
import { fetchSessionChart } from './_yahooChart.js';

const MAX_SYMBOLS = 25;

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const raw = typeof request.query.symbols === 'string' ? request.query.symbols : '';
  const symbols = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_SYMBOLS);

  if (!symbols.length) {
    return response.status(400).json({ error: 'symbols is required' });
  }

  const settled = await Promise.allSettled(symbols.map((symbol) => fetchSessionChart(symbol)));

  const charts = {};
  settled.forEach((outcome, index) => {
    const symbol = symbols[index].toUpperCase();
    if (outcome.status === 'fulfilled') {
      charts[symbol] = outcome.value;
    }
  });

  return response.status(200).json({ charts });
}
