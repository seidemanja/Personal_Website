// Free, public RSS/Atom feeds - no login, no paid API, no bot-detection
// bypass. The first group runs dedicated AI topic feeds; MIT Technology
// Review, Meta, and Microsoft publish general feeds instead (no AI-only
// feed exists for them), so non-AI items from those are filtered out by
// the digest prompt, not here. Anthropic, Tesla, and SpaceX have no public
// RSS feed at all, so they aren't included.
const FEEDS = [
  { name: 'The Verge', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { name: 'Ars Technica', url: 'https://arstechnica.com/ai/feed/' },
  { name: 'Wired', url: 'https://www.wired.com/feed/tag/ai/latest/rss' },
  { name: 'OpenAI', url: 'https://openai.com/news/rss.xml' },
  { name: 'Google AI', url: 'https://blog.google/innovation-and-ai/technology/ai/rss/' },
  { name: 'MIT Technology Review', url: 'https://www.technologyreview.com/feed/' },
  { name: 'Meta', url: 'https://about.fb.com/news/feed/', windowHours: 336 },
  { name: 'Microsoft', url: 'https://blogs.microsoft.com/feed/', windowHours: 408 },
  { name: 'Nvidia', url: 'https://blogs.nvidia.com/feed/', windowHours: 336 },
  { name: 'Google', url: 'https://blog.google/rss/', windowHours: 336 },
  // Popular AI newsletters/commentators with their own public feeds - each
  // given a window matched to its actual publishing cadence (checked
  // directly against each feed) so a quieter one doesn't just disappear.
  { name: 'The Rundown AI (Rowan Cheung)', url: 'https://www.therundown.ai/feed', windowHours: 120 },
  { name: "Ben's Bites", url: 'https://www.bensbites.com/feed', windowHours: 168 },
  { name: 'TLDR AI', url: 'https://tldr.tech/api/rss/ai', windowHours: 120 },
  { name: 'Import AI (Jack Clark)', url: 'https://importai.substack.com/feed', windowHours: 504 },
  { name: 'Latent Space', url: 'https://www.latent.space/feed', windowHours: 168 },
  { name: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', windowHours: 120 },
  { name: 'Sam Altman', url: 'https://blog.samaltman.com/posts.atom', windowHours: 2160 },
  { name: 'Zvi Mowshowitz', url: 'https://thezvi.substack.com/feed', windowHours: 168 },
  { name: 'Gary Marcus', url: 'https://garymarcus.substack.com/feed', windowHours: 168 },
  { name: 'Ethan Mollick (One Useful Thing)', url: 'https://www.oneusefulthing.org/feed', windowHours: 168 },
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
      description: stripHtml(field('content:encoded') || field('description')).slice(0, 500),
      publisher,
    };
  });

  const fromAtom = entries.map((entry) => {
    const linkMatch = entry.match(/<link[^>]*href="([^"]*)"[^>]*\/?>/);
    const published = entry.match(/<(?:published|updated)>([\s\S]*?)<\/(?:published|updated)>/)?.[1];
    const summary = entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1]
      || entry.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1];
    return {
      title: stripHtml(entry.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1]),
      link: linkMatch ? decodeXml(linkMatch[1]) : null,
      publishedAt: published ? new Date(published).toISOString() : null,
      description: stripHtml(summary).slice(0, 500),
      publisher,
    };
  });

  return [...fromRss, ...fromAtom].filter(
    (a) => a.title && a.link && a.publishedAt && Number.isFinite(new Date(a.publishedAt).getTime()),
  );
}

export async function fetchAiNewsArticles(defaultWindowHours, maxArticles, maxPerFeed = 6) {
  const now = Date.now();

  const settled = await Promise.allSettled(
    FEEDS.map(async (feed) => {
      const response = await fetch(feed.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PersonalStocksApp/1.0; RSS reader)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`${feed.name} feed returned ${response.status}`);
      const cutoff = now - (feed.windowHours ?? defaultWindowHours) * 3600000;
      const filtered = parseFeed(await response.text(), feed.name).filter((article) => {
        const publishedMs = new Date(article.publishedAt).getTime();
        return publishedMs >= cutoff && publishedMs <= now + 5 * 60000;
      });
      // Cap per feed so one prolific outlet can't crowd out quieter ones
      // before the overall cap below is even applied.
      return filtered
        .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
        .slice(0, maxPerFeed);
    }),
  );

  // Dedupe by link (keep first occurrence, in FEEDS order), still grouped
  // per feed so the round-robin below can give every feed a fair shot.
  const seenLinks = new Set();
  const perFeed = settled.map((r) => {
    if (r.status !== 'fulfilled') return [];
    return r.value.filter((article) => {
      if (seenLinks.has(article.link)) return false;
      seenLinks.add(article.link);
      return true;
    });
  });

  // Round-robin across feeds (one from each, then a second from each, ...)
  // so a handful of prolific feeds can't fill the whole cap before a
  // quieter one gets even a single slot.
  const selected = [];
  for (let round = 0; selected.length < maxArticles; round++) {
    let addedAny = false;
    for (const list of perFeed) {
      if (round >= list.length) continue;
      selected.push(list[round]);
      addedAny = true;
      if (selected.length >= maxArticles) break;
    }
    if (!addedAny) break;
  }

  return selected.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}
