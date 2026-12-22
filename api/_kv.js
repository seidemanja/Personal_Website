// Thin wrapper over Upstash's REST API (Redis-backed) - used by anything
// that needs to persist data server-side. Reads either naming convention a
// Vercel Storage integration might create, so nothing needs renaming there.
function restConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return { url, token };
}

export function kvConfigured() {
  const { url, token } = restConfig();
  return Boolean(url && token);
}

export async function kvGet(key) {
  const { url, token } = restConfig();
  if (!url || !token) throw new Error('Storage is not configured yet');

  const response = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`Upstream status ${response.status}`);

  const data = await response.json();
  return typeof data?.result === 'string' ? JSON.parse(data.result) : null;
}

export async function kvSet(key, value) {
  const { url, token } = restConfig();
  if (!url || !token) throw new Error('Storage is not configured yet');

  const response = await fetch(`${url}/set/${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error(`Upstream status ${response.status}`);
}
