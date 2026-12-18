import { requireSession } from './_stocksAuth.js';
import { fetchSessionChart } from './_yahooChart.js';
import { fetchHistoricalChart, isHistoricalRange } from './_historicalChart.js';

const MAX_SYMBOLS = 25;

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const symbolsRaw =
    typeof request.query.symbols === 'string' ? request.query.symbols : '';

  if (symbolsRaw) {
    const symbols = symbolsRaw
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

  const symbol =
    typeof request.query.symbol === 'string' ? request.query.symbol.trim() : '';

  if (!symbol) {
    return response.status(400).json({ error: 'symbol or symbols is required' });
  }

  const range = typeof request.query.range === 'string' ? request.query.range : 'today';
  if (range !== 'today' && !isHistoricalRange(range)) {
    return response.status(400).json({ error: 'Invalid chart range' });
  }

  try {
    const chart = range === 'today'
      ? await fetchSessionChart(symbol)
      : await fetchHistoricalChart(symbol, range);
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
