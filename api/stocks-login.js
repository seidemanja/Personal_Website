import { createSessionCookie } from './_stocksAuth.js';

async function readJsonBody(request) {
  if (request.body && typeof request.body === 'object') {
    return request.body;
  }

  const chunks = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return chunks.length
    ? JSON.parse(Buffer.concat(chunks).toString('utf8'))
    : {};
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return response.status(405).json({ error: 'Method not allowed' });
  }

  const expected = process.env.STOCKS_PASSCODE;

  if (!expected) {
    return response.status(503).json({ error: 'Stocks app is not configured' });
  }

  let body;

  try {
    body = await readJsonBody(request);
  } catch {
    return response.status(400).json({ error: 'Invalid request' });
  }

  if (typeof body?.passcode !== 'string' || body.passcode !== expected) {
    return response.status(401).json({ error: 'Incorrect passcode' });
  }

  response.setHeader('Set-Cookie', createSessionCookie());
  return response.status(200).json({ ok: true });
}
