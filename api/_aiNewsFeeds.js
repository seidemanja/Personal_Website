// Free, public RSS/Atom feeds from reputable AI/tech outlets - no login, no
// paid API, no bot-detection bypass. Each outlet runs its own dedicated AI
// topic feed except MIT Technology Review, which is general but heavily
// AI-focused; non-AI items from it are filtered out by the digest prompt,
// not here.
const FEEDS = [
  { name: 'The Verge', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { name: 'Ars Technica', url: 'https://arstechnica.com/ai/feed/' },
  { name: 'Wired', url: 'https://www.wired.com/feed/tag/ai/latest/rss' },
  { name: 'MIT Technology Review', url: 'https://www.technologyreview.com/feed/' },
];

function decodeXml(value) {
  return (value || '').replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code) => {
      const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
      if (code[0] !== '#') return named[code.toLowerCase()] ?? entity;
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity;
    });
}

function stripHtml(value) {
  return decodeXml(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseFeed(xml, publisher) {
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => body);
  const entries = [...xml.matchAll(/<entry[^>]*>([\s\S]*?)<\/entry>/g)].map(([, body]) => body);

  const fromRss = items.map((item) => {
    const field = (tag) => item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`))?.[1];
    return {
      title: stripHtml(field('title')),
      link: decodeXml(field('link'))?.trim(),
      publishedAt: field('pubDate') ? new Date(field('pubDate')).toISOString() : null,
      publisher,
    };
  });

  const fromAtom = entries.map((entry) => {
    const linkMatch = entry.match(/<link[^>]*href="([^"]*)"[^>]*\/?>/);
    const published = entry.match(/<(?:published|updated)>([\s\S]*?)<\/(?:published|updated)>/)?.[1];
    return {
      title: stripHtml(entry.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1]),
      link: linkMatch ? decodeXml(linkMatch[1]) : null,
      publishedAt: published ? new Date(published).toISOString() : null,
      publisher,
    };
  });

  return [...fromRss, ...fromAtom].filter(
    (a) => a.title && a.link && a.publishedAt && Number.isFinite(new Date(a.publishedAt).getTime()),
  );
}

export async function fetchAiNewsArticles(windowHours, maxArticles) {
  const settled = await Promise.allSettled(
    FEEDS.map(async (feed) => {
      const response = await fetch(feed.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PersonalStocksApp/1.0; RSS reader)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`${feed.name} feed returned ${response.status}`);
      return parseFeed(await response.text(), feed.name);
    }),
  );

  const cutoff = Date.now() - windowHours * 3600000;
  const byLink = new Map();

  settled
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value)
    .forEach((article) => {
      const publishedMs = new Date(article.publishedAt).getTime();
      if (publishedMs < cutoff || publishedMs > Date.now() + 5 * 60000) return;
      if (!byLink.has(article.link)) byLink.set(article.link, article);
    });

  return [...byLink.values()]
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, maxArticles);
}
