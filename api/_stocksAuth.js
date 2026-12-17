import crypto from 'node:crypto';

const COOKIE_NAME = 'stocks_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year - "stay logged in on this phone"

function secret() {
  return process.env.STOCKS_PASSCODE || '';
}

function sign(value) {
  return crypto.createHmac('sha256', secret()).update(value).digest('hex');
}

function parseCookies(header = '') {
  return header.split(';').reduce((cookies, part) => {
    const [rawName, ...rawValue] = part.trim().split('=');
    if (!rawName) return cookies;
    cookies[rawName] = decodeURIComponent(rawValue.join('=') || '');
    return cookies;
  }, {});
}

function cookieAttributes(maxAgeSeconds) {
  const secureAttr = process.env.VERCEL ? ' Secure;' : '';
  return `Path=/; HttpOnly;${secureAttr} SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function createSessionCookie() {
  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const token = `${expiresAt}.${sign(String(expiresAt))}`;
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; ${cookieAttributes(
    SESSION_MAX_AGE_SECONDS,
  )}`;
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; ${cookieAttributes(0)}`;
}

export function hasValidSession(request) {
  if (!secret()) {
    return false;
  }

  const cookies = parseCookies(request.headers.cookie);
  const token = cookies[COOKIE_NAME] || '';
  const [expiresAtRaw, signature] = token.split('.');

  if (!expiresAtRaw || !signature) {
    return false;
  }

  const expectedBuf = Buffer.from(sign(expiresAtRaw), 'hex');
  const actualBuf = Buffer.from(signature, 'hex');

  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return false;
  }

  const expiresAt = Number(expiresAtRaw);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

export function requireSession(request, response) {
  if (!secret()) {
    response.status(503).json({ error: 'Stocks app is not configured' });
    return false;
  }

  if (!hasValidSession(request)) {
    response.status(401).json({ error: 'Unauthorized' });
    return false;
  }

  return true;
}
