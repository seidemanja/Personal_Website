import { createHash } from 'node:crypto';
import { kvGet, kvSet } from './_kv.js';

// Keeps news summaries between page loads so the AI is only paid for when
// there is genuinely something new to say:
//
//  - every article already seen is remembered (by id), and so are the summary
//    items written for it, grouped in "batches" with the articles they covered;
//  - a page load fetches the feeds (free) and compares - if nothing is new,
//    the stored items are returned and no AI call is made;
//  - if there are new articles, only those are sent to the AI, together with
//    what has already been reported so it can skip repeats;
//  - a batch drops out once all of its articles have aged out of the window;
//  - every few hours (or when a lot is new at once) the whole current window
//    is summarized again from scratch so the "biggest items first" ranking
//    doesn't drift.

const MIN_CALL_GAP_MS = 10 * 60 * 1000;
const FULL_REFRESH_MS = 6 * 3600000;
const SMALL_BATCH = 5;

export function shortHash(value) {
  return createHash('md5').update(String(value)).digest('hex').slice(0, 16);
}

const articleId = (article) => article.uuid || article.link || article.url || article.id;

function flatten(batches) {
  // Newest batch first; each batch keeps the order the AI gave it.
  return [...batches].reverse().flatMap((batch) => batch.items);
}

// summarize({ articles, existingItems, mode }) -> array of items.
export async function incrementalItems({ key, articles, windowHours, fullRefreshNew = 15, maxItems = 10, summarize }) {
  const now = Date.now();
  const windowMs = windowHours * 3600000;
  const cutoff = now - windowMs;

  const stored = await kvGet(key).catch(() => null);
  const state = stored && stored.seen && stored.batches ? stored : { seen: {}, batches: [], lastCallAt: 0, lastFullAt: 0 };

  // Remember ids for twice the window so a re-fetched old article isn't
  // mistaken for a new one; drop batches whose articles have all aged out.
  for (const [id, publishedMs] of Object.entries(state.seen)) {
    if (publishedMs < now - 2 * windowMs) delete state.seen[id];
  }
  state.batches = state.batches.filter((batch) => batch.ids.some((id) => (state.seen[id] ?? 0) >= cutoff));

  const withIds = articles.filter((article) => articleId(article));
  const fresh = withIds.filter((article) => state.seen[articleId(article)] === undefined);
  const current = flatten(state.batches);
  if (!fresh.length) return { items: current.slice(0, maxItems), called: false };

  const needFull =
    !state.lastFullAt || now - state.lastFullAt > FULL_REFRESH_MS || fresh.length >= fullRefreshNew || !state.batches.length;
  // A trickle of new articles waits for the next visit instead of costing a call each time.
  if (!needFull && fresh.length < SMALL_BATCH && now - state.lastCallAt < MIN_CALL_GAP_MS) {
    return { items: current.slice(0, maxItems), called: false };
  }

  const markSeen = (list) => list.forEach((article) => {
    state.seen[articleId(article)] = new Date(article.publishedAt).getTime() || now;
  });

  try {
    if (needFull) {
      const items = await summarize({ articles: withIds, existingItems: [], mode: 'full' });
      markSeen(withIds);
      state.batches = [{ at: now, ids: withIds.map(articleId), items }];
      state.lastFullAt = now;
    } else {
      const items = await summarize({ articles: fresh, existingItems: current, mode: 'incremental' });
      markSeen(fresh);
      if (items.length) state.batches.push({ at: now, ids: fresh.map(articleId), items });
      else state.batches.push({ at: now, ids: fresh.map(articleId), items: [] });
    }
    state.lastCallAt = now;
  } catch (error) {
    // Keep showing what was already summarized rather than failing the page.
    if (current.length || state.lastCallAt) return { items: current.slice(0, maxItems), called: false, error: true };
    throw error;
  }

  await kvSet(key, state).catch(() => {});
  return { items: flatten(state.batches).slice(0, maxItems), called: true };
}
