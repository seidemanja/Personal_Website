import { requireSession } from './_stocksAuth.js';

// Single-user app - one fixed key holds the whole "lists" blob.
const STORAGE_KEY = 'stocks:lists:v1';

function restConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return { url, token };
}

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

export default async function handler(request, response) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    response.setHeader('Allow', 'GET, POST');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  if (!requireSession(request, response)) {
    return undefined;
  }

  const { url, token } = restConfig();

  if (!url || !token) {
    return response.status(503).json({ error: 'Storage is not configured yet' });
  }

  if (request.method === 'GET') {
    try {
      const upstream = await fetch(`${url}/get/${STORAGE_KEY}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!upstream.ok) {
        throw new Error(`Upstream status ${upstream.status}`);
      }

      const data = await upstream.json();
      // null/undefined result means the key has never been saved - distinct
      // from an explicitly saved empty array, so the client can tell "never
      // synced yet" apart from "deliberately has zero lists."
      const lists = typeof data?.result === 'string' ? JSON.parse(data.result) : null;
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
    const upstream = await fetch(`${url}/set/${STORAGE_KEY}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
      body: JSON.stringify(body.lists),
    });

    if (!upstream.ok) {
      throw new Error(`Upstream status ${upstream.status}`);
    }

    return response.status(200).json({ ok: true });
  } catch (error) {
    return response.status(502).json({
      error: 'Could not save to storage',
      message: error instanceof Error ? error.message : undefined,
    });
  }
}
