import { requireSession } from './_stocksAuth.js';
import { kvGet, kvSet, kvConfigured } from './_kv.js';
import { getValuations, rebuildValuations, getJudgmentPackets, submitVerdicts } from './_valuationScreen.js';

// Single-user app - one fixed key holds the whole "lists" blob.
const STORAGE_KEY = 'stocks:lists:v1';

async function readJsonBody(request) {
  if (request.body && typeof request.body === 'object') {
    return request.body;
  }

  const chunks = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function isAuthorizedCron(request) {
  if (!process.env.CRON_SECRET) return false;
  const auth = request.headers?.authorization || '';
  return auth === `Bearer ${process.env.CRON_SECRET}`;
}

export default async function handler(request, response) {
  // Cron-triggered valuation rebuild - checked before the session gate,
  // since Vercel Cron calls this with no browser session, only the secret.
  if (request.query.rebuildValuations) {
    if (!isAuthorizedCron(request)) {
      return response.status(401).json({ error: 'Unauthorized' });
    }
    try {
      const result = await rebuildValuations();
      return response.status(200).json({ ok: true, ...result });
    } catch (error) {
      return response.status(502).json({
        error: 'Valuation rebuild failed',
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  // The scheduled Claude session picks up candidates waiting for judgment and
  // sends its verdicts back - same secret as the cron, no browser session.
  if (request.query.judgmentPackets) {
    if (!isAuthorizedCron(request)) return response.status(401).json({ error: 'Unauthorized' });
    try {
      const limit = Math.min(Math.max(Number(request.query.limit) || 3, 1), 5);
      return response.status(200).json(await getJudgmentPackets(limit));
    } catch (error) {
      return response.status(502).json({ error: 'Could not load packets', message: error instanceof Error ? error.message : undefined });
    }
  }

  if (request.query.submitVerdicts) {
    if (!isAuthorizedCron(request)) return response.status(401).json({ error: 'Unauthorized' });
    if (request.method !== 'POST') return response.status(405).json({ error: 'POST required' });
    try {
      const body = await readJsonBody(request);
      return response.status(200).json({ ok: true, ...(await submitVerdicts(body?.verdicts)) });
    } catch (error) {
      return response.status(400).json({ error: 'Could not store verdicts', message: error instanceof Error ? error.message : undefined });
    }
  }

  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('Allow', 'GET, POST');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  if (request.query.valuations) {
    try {
      return response.status(200).json(await getValuations());
    } catch (error) {
      return response.status(502).json({
        error: 'Could not load valuations',
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  if (!kvConfigured()) {
    return response.status(503).json({ error: 'Storage is not configured yet' });
  }

  if (request.method === 'GET') {
    try {
      // null means the key has never been saved - distinct from an
      // explicitly saved empty array, so the client can tell "never synced
      // yet" apart from "deliberately has zero lists."
      const lists = await kvGet(STORAGE_KEY);
      return response.status(200).json({ lists });
    } catch (error) {
      return response.status(502).json({
        error: 'Could not reach storage',
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  let body;
  try {
    body = await readJsonBody(request);
  } catch {
    return response.status(400).json({ error: 'Invalid JSON body' });
  }

  if (!Array.isArray(body?.lists)) {
    return response.status(400).json({ error: 'lists must be an array' });
  }

  try {
    await kvSet(STORAGE_KEY, body.lists);
    return response.status(200).json({ ok: true });
  } catch (error) {
    return response.status(502).json({
      error: 'Could not save to storage',
      message: error instanceof Error ? error.message : undefined,
    });
  }
}
