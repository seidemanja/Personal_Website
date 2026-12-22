import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import styles from './StockTrackerPage.module.css';

const LISTS_STORAGE_KEY = 'stocksApp.lists.v1';
const REF_SEED_KEY = 'stocksApp.refsSeeded.v1';
const COLUMN_ORDER_KEY = 'stocksApp.columnOrder.v1';

// One-time starter Ref values for a list named "List 1" - only fills symbols
// that don't already have a Ref set, and only ever runs once (tracked by
// REF_SEED_KEY) so clearing a value later doesn't bring it back.
const DEFAULT_REFS = {
  AWK: 135.11,
  MCD: 274.39,
  DUK: 121.1,
  WM: 124.03,
  WMT: 50.77,
  AMZN: 172.88,
  MSFT: 327.47,
  ORLY: 53.12,
  UNH: 327.79,
  RSG: 221.64,
  MA: 345.96,
  V: 215.68,
  VTV: 206.75,
  'BRK-B': 461.8,
  ETR: 89.28,
  VTI: 339.86,
  NEE: 76.32,
  PGR: 178.64,
  GOOGL: 182.14,
  ABBV: 184.34,
  SCHG: 33.05,
  META: 194.83,
};

const STATUS_LABELS = {
  'pre-market': { label: 'Pre-Market', className: 'statusPre' },
  open: { label: 'Market Open', className: 'statusOpen' },
  'after-hours': { label: 'After-Hours', className: 'statusPost' },
  closed: { label: 'Closed', className: 'statusClosed' },
};

const SORTABLE_COLUMNS = [
  { key: 'symbol', label: 'Symbol', get: (symbol) => symbol },
  { key: 'price', label: 'Price', get: (symbol, quote) => quote?.livePrice },
  { key: 'trend', label: 'Trend', sortable: false },
  { key: 'ref', label: 'Ref', get: (symbol, quote, refs) => refs?.[symbol] },
  {
    key: 'refPercent',
    label: 'To Ref',
    get: (symbol, quote, refs) => refToPercent(quote, refs?.[symbol]),
  },
  { key: 'regPrice', label: 'Reg. Price', get: (symbol, quote) => quote?.regularMarketPrice },
  { key: 'today', label: 'Today', get: (symbol, quote) => regularSessionPercent(quote) },
  { key: 'preMkt', label: 'Pre-Mkt', get: (symbol, quote) => quote?.preMarketChangePercent },
  { key: 'afterHrs', label: 'After-Hrs', get: (symbol, quote) => quote?.postMarketChangePercent },
  { key: 'prevClose', label: 'Prev Close', get: (symbol, quote) => quote?.previousClose },
  { key: 'pe', label: 'P/E', get: (symbol, quote) => quote?.trailingPE },
  { key: 'divYield', label: 'Div Yld', get: (symbol, quote) => quote?.dividendYieldPercent },
  { key: 'earnings', label: 'Earnings', get: (symbol, quote) => quote?.earningsDates?.[0] },
];

function isMissing(value) {
  return value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value));
}

// The regular session's own price/percent change - always shown, even pre-market,
// after-hours, or overnight. Before today's regular session opens this is still
// yesterday's close-to-close change, which is the most recently completed regular
// session and exactly what should be displayed.
function regularSessionPercent(quote) {
  return quote?.regularMarketChangePercent;
}

// The percent that matches whatever price is currently shown as "live".
function liveChangePercent(quote) {
  if (quote.status === 'pre-market' && typeof quote.preMarketChangePercent === 'number') {
    return quote.preMarketChangePercent;
  }
  if (quote.status === 'after-hours' && typeof quote.postMarketChangePercent === 'number') {
    return quote.postMarketChangePercent;
  }
  return quote.regularMarketChangePercent;
}

// Percent change of the current live price relative to the reference price -
// positive when the stock has risen above Ref, negative when it's still below it.
function refToPercent(quote, ref) {
  if (!quote || typeof quote.livePrice !== 'number' || typeof ref !== 'number' || !ref) {
    return null;
  }
  return ((quote.livePrice - ref) / ref) * 100;
}

// The list's columns, in the order they should render - everything except
// "symbol" (always pinned first) and the trailing remove button. Persisted
// across all lists as the user's chosen default.
const REORDERABLE_COLUMN_KEYS = SORTABLE_COLUMNS.filter((c) => c.key !== 'symbol').map(
  (c) => c.key,
);

function loadColumnOrder() {
  try {
    const raw = window.localStorage.getItem(COLUMN_ORDER_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return REORDERABLE_COLUMN_KEYS;
    const valid = parsed.filter((key) => REORDERABLE_COLUMN_KEYS.includes(key));
    const missing = REORDERABLE_COLUMN_KEYS.filter((key) => !valid.includes(key));
    return [...valid, ...missing];
  } catch {
    return REORDERABLE_COLUMN_KEYS;
  }
}

function saveColumnOrder(order) {
  try {
    window.localStorage.setItem(COLUMN_ORDER_KEY, JSON.stringify(order));
  } catch {
    // ignore - reordering just won't persist
  }
}

function seedDefaultRefs(lists) {
  try {
    if (window.localStorage.getItem(REF_SEED_KEY)) {
      return lists;
    }
    window.localStorage.setItem(REF_SEED_KEY, '1');
  } catch {
    return lists;
  }

  return lists.map((list) => {
    if (list.name.trim().toLowerCase() !== 'list 1') return list;

    const nextRefs = { ...list.refs };
    let changed = false;
    list.symbols.forEach((symbol) => {
      if (nextRefs[symbol] === undefined && DEFAULT_REFS[symbol] !== undefined) {
        nextRefs[symbol] = DEFAULT_REFS[symbol];
        changed = true;
      }
    });

    return changed ? { ...list, refs: nextRefs } : list;
  });
}

function readLists() {
  try {
    const raw = window.localStorage.getItem(LISTS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const lists = Array.isArray(parsed)
      ? parsed.map((list) => ({ ...list, refs: list.refs || {} }))
      : [];
    return seedDefaultRefs(lists);
  } catch {
    return [];
  }
}

function writeLists(lists) {
  try {
    window.localStorage.setItem(LISTS_STORAGE_KEY, JSON.stringify(lists));
  } catch {
    // Storage unavailable (private browsing, quota, etc.) - lists just won't persist.
  }
}

const VISIT_STORAGE_PREFIX = 'stocksApp.tickerVisit.v1.';

function formatEarningsDates(quote) {
  const dates = quote?.earningsDates || [];
  if (!dates.length) return '—';
  const format = day => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: '2-digit', timeZone: 'UTC',
  });
  return (dates.length > 1 ? format(dates[0]) + ' – ' + format(dates.at(-1)) : format(dates[0])) +
    (quote.earningsEstimated ? ' (est.)' : '');
}

function compareTickerVisit(symbol, quote, articles) {
  const key = VISIT_STORAGE_PREFIX + symbol;
  let previous;
  try { previous = JSON.parse(window.localStorage.getItem(key) || 'null'); } catch {}
  const now = Date.now();
  const ids = articles.map(a => a.uuid || a.link).filter(Boolean);
  const snapshot = { visitedAt: now, price: quote.livePrice, ids, earnings: quote.earningsDates || [] };
  try { window.localStorage.setItem(key, JSON.stringify(snapshot)); } catch {}
  if (!previous?.visitedAt) return { firstVisit: true };
  const priceChange = Number.isFinite(previous.price) && previous.price > 0 && Number.isFinite(quote.livePrice)
    ? ((quote.livePrice - previous.price) / previous.price) * 100 : null;
  const oldIds = new Set(previous.ids || []);
  const newArticles = articles.filter(a => {
    const published = new Date(a.publishedAt).getTime();
    return !oldIds.has(a.uuid || a.link) && Number.isFinite(published) && published > previous.visitedAt;
  }).slice(0, 3);
  const oldEarnings = JSON.stringify(previous.earnings || []);
  const newEarnings = JSON.stringify(snapshot.earnings);
  return {
    visitedAt: previous.visitedAt, priceChange, newArticles,
    earningsChanged: oldEarnings !== newEarnings && snapshot.earnings.length > 0,
  };
}

function formatPrice(value, currency) {
  if (typeof value !== 'number') {
    return '—';
  }
  const prefix = currency === 'USD' || !currency ? '$' : '';
  return `${prefix}${value.toFixed(2)}`;
}

function formatPercent(value) {
  if (typeof value !== 'number') {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

function formatFractionPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(1)}%`;
}

function percentClassName(value) {
  if (typeof value !== 'number') {
    return '';
  }
  return value > 0 ? styles.positive : value < 0 ? styles.negative : '';
}

function formatRelativeTime(value) {
  if (!value) return '';
  const date = new Date(value);
  const diffMs = Date.now() - date.getTime();
  if (!Number.isFinite(diffMs)) return '';

  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

async function callStocksApi(path, options = {}) {
  const response = await fetch(path, { ...options, credentials: 'same-origin' });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(body?.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }

  return body;
}

function PasscodeGate({ onLoggedIn }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }

    setChecking(true);
    setError('');

    try {
      await callStocksApi('/api/stocks-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });
      onLoggedIn();
    } catch (err) {
      setError(
        err?.status === 401
          ? 'Incorrect passcode.'
          : 'Could not log in right now. Try again.',
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className={styles.pinGate}>
      <form className={styles.pinForm} onSubmit={handleSubmit}>
        <label htmlFor="stocks-passcode">Enter passcode</label>
        <input
          id="stocks-passcode"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoFocus
        />
        <button type="submit" disabled={checking || !value.trim()}>
          {checking ? 'Checking…' : 'Log in'}
        </button>
        {error ? <p className={styles.pinError}>{error}</p> : null}
        <p className={styles.muted}>
          This device will stay logged in until you tap Lock.
        </p>
      </form>
    </div>
  );
}

const SESSION_COLORS = { pre: '#f59e0b', regular: '#1d4ed8', post: '#7c3aed' };
const sessionColor = (session) => SESSION_COLORS[session] || SESSION_COLORS.regular;

function splitIntoSessionSegments(points) {
  const segments = [];
  let current = { session: points[0].session, points: [points[0]] };
  for (let i = 1; i < points.length; i += 1) {
    const point = points[i];
    if (point.session !== current.session || (point.day && points[i - 1].day && point.day !== points[i - 1].day)) {
      segments.push(current);
      current = { session: point.session, points: [points[i - 1], point] };
    } else {
      current.points.push(point);
    }
  }
  segments.push(current);
  return segments;
}

function IntradayChart({ points, previousClose }) {
  const width = 600;
  const height = 220;
  const padding = { top: 16, right: 12, bottom: 16, left: 48 };

  if (!points || points.length < 2) {
    return <div className={styles.chartEmpty}>No chart data yet today.</div>;
  }

  const prices = points.map((point) => point.price);
  if (typeof previousClose === 'number') {
    prices.push(previousClose);
  }
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const span = Math.max(maxPrice - minPrice, maxPrice * 0.002 || 0.5);
  const yFor = (price) => {
    const ratio = (price - minPrice) / span;
    return padding.top + (1 - ratio) * (height - padding.top - padding.bottom);
  };
  const xFor = (index) =>
    padding.left +
    (index / (points.length - 1)) * (width - padding.left - padding.right);

  const segments = splitIntoSessionSegments(points);
  const presentSessions = new Set(segments.map((segment) => segment.session));

  return (
    <div className={styles.chartWrap}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className={styles.chartSvg}
        role="img"
        aria-label="Intraday price trajectory, pre-market, regular session, and after-hours"
      >
        {typeof previousClose === 'number' ? (
          <>
            <line
              x1={padding.left}
              x2={width - padding.right}
              y1={yFor(previousClose)}
              y2={yFor(previousClose)}
              stroke="#9ca3af"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <text
              x={padding.left}
              y={yFor(previousClose) - 4}
              className={styles.chartRefLabel}
            >
              Prev Close {formatPrice(previousClose)}
            </text>
          </>
        ) : null}
        {segments.map((segment, index) => {
          const path = segment.points
            .map((point, pointIndex) => {
              const pointGlobalIndex = points.indexOf(point);
              const command = pointIndex === 0 ? 'M' : 'L';
              return `${command}${xFor(pointGlobalIndex)},${yFor(point.price)}`;
            })
            .join(' ');
          return (
            <path
              // eslint-disable-next-line react/no-array-index-key
              key={`${segment.session}-${index}`}
              d={path}
              fill="none"
              stroke={sessionColor(segment.session)}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
      </svg>
      <div className={styles.chartDates}>
        {[...new Set(points.map((point) => point.day))].filter(Boolean).map((day) => (
          <span key={day}>{new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</span>
        ))}
      </div>
      <div className={styles.chartLegend}>
        {presentSessions.has('pre') ? (
          <span className={styles.legendItem}>
            <i style={{ background: sessionColor('pre') }} /> Pre-Market
          </span>
        ) : null}
        {presentSessions.has('regular') ? (
          <span className={styles.legendItem}>
            <i style={{ background: sessionColor('regular') }} /> Regular Session
          </span>
        ) : null}
        {presentSessions.has('post') ? (
          <span className={styles.legendItem}>
            <i style={{ background: sessionColor('post') }} /> After-Hours
          </span>
        ) : null}
      </div>
    </div>
  );
}

function NewsFeed({ articles, emptyText, showTickerBadges }) {
  if (articles === null || articles === undefined) {
    return <p className={styles.muted}>Loading news…</p>;
  }
  if (articles.length === 0) {
    return <p className={styles.muted}>{emptyText}</p>;
  }
  return (
    <ul className={styles.newsList}>
      {articles.map((article) => (
        <li key={article.uuid || article.link}>
          <a
            href={article.link}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.newsLink}
          >
            {article.title}
          </a>
          <span className={styles.newsMeta}>
            {article.publisher}
            {article.publisher ? ' · ' : ''}
            {formatRelativeTime(article.publishedAt)}
            {showTickerBadges && article.matchedSymbols?.length
              ? ` · ${article.matchedSymbols.join(', ')}`
              : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

const CHART_RANGES = [
  ['today', 'Today'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'],
  ['1y', '1Y'], ['5y', '5Y'], ['10y', '10Y'], ['max', 'Max'],
];

function HistoricalChart({ points }) {
  if (!points || points.length < 2) return <p className={styles.chartEmpty}>No historical data available.</p>;
  const low = Math.min(...points.map(p => p.price));
  const high = Math.max(...points.map(p => p.price));
  const span = high - low || Math.max(high * 0.002, 0.01);
  const first = points[0].t;
  const last = points.at(-1).t;
  const x = t => 48 + (t - first) / (last - first || 1) * 540;
  const y = price => 16 + (1 - (price - low) / span) * 188;
  const path = points.map((p, i) => (i ? 'L' : 'M') + x(p.t) + ',' + y(p.price)).join(' ');
  const label = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className={styles.chartWrap}>
      <svg viewBox="0 0 600 220" className={styles.chartSvg} role="img" aria-label="Historical closing prices">
        <text x="2" y="16" className={styles.chartRefLabel}>{formatPrice(high)}</text>
        <text x="2" y="204" className={styles.chartRefLabel}>{formatPrice(low)}</text>
        <path d={path} fill="none" stroke={SESSION_COLORS.regular} strokeWidth="2" strokeLinejoin="round" />
      </svg>
      <div className={styles.chartDates}><span>{label(first)}</span><span>{label(last)}</span></div>
    </div>
  );
}

function formatAge(timestamp) {
  const hours = (Date.now() - timestamp) / 3600000;
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${Math.round(hours)} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

// Everything that could mean the Valuations tab is quietly out of date or
// degraded - surfaced on the tab itself so a failing daily run can't hide
// behind yesterday's results.
function getValuationWarnings(valuations) {
  if (!valuations) return [];
  const warnings = [];
  if (valuations.loadError) {
    warnings.push({ level: 'error', text: 'Could not load the valuation results from the server.' });
    return warnings;
  }
  const { generatedAt, lastAttemptAt, lastAttemptError } = valuations;
  if (lastAttemptError) {
    warnings.push({
      level: 'error',
      text: `The latest scan${lastAttemptAt ? ` (${formatAge(lastAttemptAt)})` : ''} FAILED: ${lastAttemptError}. ${generatedAt ? `Showing the last good results from ${formatAge(generatedAt)}.` : ''}`,
    });
  } else if (generatedAt && Date.now() - generatedAt > 36 * 3600000) {
    warnings.push({
      level: 'error',
      text: `These results are ${formatAge(generatedAt)} old - the daily scan should refresh them every day, so it may not be running.${lastAttemptAt ? ` Last attempt: ${formatAge(lastAttemptAt)}.` : ' No scan attempt has been recorded.'}`,
    });
  }
  if (generatedAt && valuations.universeSize && valuations.refreshedCount != null) {
    const share = valuations.refreshedCount / valuations.universeSize;
    if (share < 0.9) {
      warnings.push({
        level: 'warn',
        text: `Only ${valuations.refreshedCount} of ${valuations.universeSize} companies refreshed in the latest scan (the rest are using older numbers) - the data source may be throttling.`,
      });
    }
  }
  if (valuations.pendingJudgmentCount > 0) {
    const waiting = `${valuations.pendingJudgmentCount} candidate${valuations.pendingJudgmentCount === 1 ? ' is' : 's are'} waiting for the daily AI analysis`;
    const judgedAt = valuations.judgedAt;
    const overdue = !judgedAt || Date.now() - judgedAt > 36 * 3600000;
    warnings.push({
      level: overdue ? 'error' : 'warn',
      text: `${waiting}; until it runs, those show their last verdict (or none).${judgedAt ? ` Last analysis ${formatAge(judgedAt)}.` : ' No analysis has been received yet.'}`,
    });
  }
  if (valuations.judgmentFailedCount > 0) {
    warnings.push({
      level: 'warn',
      text: `${valuations.judgmentFailedCount} candidate${valuations.judgmentFailedCount === 1 ? '' : 's'} could not be analyzed in the latest scan (AI step failed) and may be missing or showing an older verdict.${valuations.judgmentErrors?.length ? ` Reason: ${valuations.judgmentErrors[0]}` : ''}`,
    });
  }
  return warnings;
}

function ValuationStatus({ valuations, warnings }) {
  if (!valuations) return null;
  return (
    <div className={styles.valuationStatus}>
      {warnings.map((warning, index) => (
        <p key={index} className={warning.level === 'error' ? styles.statusError : styles.statusWarn}>
          {warning.text}
        </p>
      ))}
      {valuations.generatedAt ? (
        <p className={styles.muted}>
          Last successful scan {formatAge(valuations.generatedAt)} ({new Date(valuations.generatedAt).toLocaleString()}).
          {' '}Screened {valuations.coveredCount ?? '?'} of {valuations.universeSize ?? '?'} S&amp;P 500 companies
          {valuations.refreshedCount != null ? ` (${valuations.refreshedCount} refreshed that run)` : ''}
          {valuations.treasuryYield != null ? `, against a ${(valuations.treasuryYield * 100).toFixed(2)}% 10-year Treasury yield` : ''}.
          {valuations.shortlistedCount != null
            ? ` ${valuations.shortlistedCount} passed the first screen${valuations.historyRejectedCount ? `, ${valuations.historyRejectedCount} then failed the ten-year-record test` : ''}.`
            : ''}
        </p>
      ) : null}
    </div>
  );
}

function ValuationDetail({ info }) {
  const isOpportunity = info.kind === 'opportunity';
  return (
    <div className={styles.valuationDetail}>
      <span className={styles.statLabel}>
        {isOpportunity ? 'Buffett & Munger view: opportunity' : 'Buffett & Munger view: overvalued'}
      </span>
      {info.sector ? (
        <p className={styles.muted}>
          <span className={styles.sectorBadge}>{info.sector}{info.industry ? ` · ${info.industry}` : ''}</span>
        </p>
      ) : null}
      {isOpportunity && info.business ? (
        <>
          <h4 className={styles.valuationDetailHeading}>What the company does</h4>
          <p>{info.business}</p>
        </>
      ) : null}
      {isOpportunity && info.moat ? (
        <>
          <h4 className={styles.valuationDetailHeading}>Competitive moat</h4>
          <p>{info.moat}</p>
        </>
      ) : null}
      {isOpportunity && info.decisionReason ? (
        <div className={styles.decisionBox}>
          <h4 className={styles.valuationDetailHeading}>Would Buffett &amp; Munger buy it now? Yes</h4>
          <p>{info.decisionReason}</p>
        </div>
      ) : null}
      <h4 className={styles.valuationDetailHeading}>Verdict</h4>
      <p>{info.thesis}</p>
      {isOpportunity && info.bull ? (
        <div className={styles.bullBox}>
          <h4 className={styles.valuationDetailHeading}>Bull case - why it could do well</h4>
          <p>{info.bull}</p>
        </div>
      ) : null}
      {isOpportunity && info.bear ? (
        <div className={styles.bearBox}>
          <h4 className={styles.valuationDetailHeading}>Bear case - reasons not to buy</h4>
          <p>{info.bear}</p>
        </div>
      ) : null}
      {isOpportunity && info.dataGaps?.length ? (
        <div className={styles.gapBox}>
          <h4 className={styles.valuationDetailHeading}>Gaps in the data behind this recommendation</h4>
          <ul>
            {info.dataGaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {isOpportunity ? (
        <p className={styles.muted}>
          {info.profitableYears != null && info.historyYears
            ? `Profitable in ${info.profitableYears} of the last ${info.historyYears} years`
            : 'Ten-year record unavailable'}
          {info.medianRoe != null ? ` · median ROE ${formatFractionPercent(info.medianRoe)}` : ''}
          {info.marginOfSafety > 0 ? ` · ${formatFractionPercent(info.marginOfSafety)} below a no-growth floor` : ''}
          {info.analyzedAt ? ` · analyzed ${formatAge(info.analyzedAt)}` : ''}
        </p>
      ) : info.analyzedAt ? (
        <p className={styles.muted}>Analyzed {formatAge(info.analyzedAt)}</p>
      ) : null}
    </div>
  );
}

function DetailPanel({ symbol, lists, valuationInfo, onSaveToggle, onNewList, onClose }) {
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [loadingQuote, setLoadingQuote] = useState(true);
  const [chartPoints, setChartPoints] = useState(null);
  const [chartMeta, setChartMeta] = useState(null);
  const [chartRange, setChartRange] = useState('today');
  const [historyPoints, setHistoryPoints] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [newsArticles, setNewsArticles] = useState(null);
  const [visitSummary, setVisitSummary] = useState(null);
  const [changeBullets, setChangeBullets] = useState(null);
  const [newsFailed, setNewsFailed] = useState(false);
  const comparedVisit = useRef(false);
  const [newListName, setNewListName] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoadingQuote(true);
    setQuoteError('');
    setQuote(null);
    setChartPoints(null);
    setChartMeta(null);
    setNewsArticles(null);

    callStocksApi(`/api/stocks-quote?symbols=${encodeURIComponent(symbol)}`)
      .then((body) => {
        if (cancelled) return;
        const result = body?.quotes?.[0];
        if (!result || result.error) {
          setQuoteError('Symbol not found.');
        } else {
          setQuote(result);
        }
      })
      .catch((err) => {
        if (!cancelled) setQuoteError(err.message || 'Lookup failed.');
      })
      .finally(() => {
        if (!cancelled) setLoadingQuote(false);
      });

    callStocksApi(`/api/stocks-chart?symbol=${encodeURIComponent(symbol)}`)
      .then((body) => {
        if (cancelled) return;
        setChartPoints(body?.points || []);
        setChartMeta(body);
      })
      .catch(() => {
        if (!cancelled) setChartPoints([]);
      });

    callStocksApi(`/api/stocks-news?symbol=${encodeURIComponent(symbol)}${valuationInfo?.name ? `&name=${encodeURIComponent(valuationInfo.name)}` : ''}`)
      .then((body) => {
        if (!cancelled) setNewsArticles(body?.articles || []);
      })
      .catch(() => {
        if (!cancelled) { setNewsFailed(true); setNewsArticles([]); }
      });

    return () => {
      cancelled = true;
    };
  }, [symbol]);

  useEffect(() => {
    if (chartRange === 'today') return undefined;
    let cancelled = false;
    setHistoryPoints(null);
    setHistoryError(false);
    callStocksApi('/api/stocks-chart?symbol=' + encodeURIComponent(symbol) + '&range=' + chartRange)
      .then(body => { if (!cancelled) setHistoryPoints(body?.points || []); })
      .catch(() => { if (!cancelled) setHistoryError(true); });
    return () => { cancelled = true; };
  }, [symbol, chartRange]);

  useEffect(() => {
    if (!quote || newsArticles === null || newsFailed || comparedVisit.current) return;
    comparedVisit.current = true;
    setVisitSummary(compareTickerVisit(symbol, quote, newsArticles));
  }, [symbol, quote, newsArticles, newsFailed]);

  useEffect(() => {
    if (!visitSummary?.newArticles?.length) return undefined;
    let cancelled = false;
    callStocksApi('/api/stocks-news?changes=1&symbol=' + encodeURIComponent(symbol) + '&since=' + visitSummary.visitedAt)
      .then(body => { if (!cancelled) setChangeBullets(body?.bullets || []); })
      .catch(() => { if (!cancelled) setChangeBullets([]); });
    return () => { cancelled = true; };
  }, [symbol, visitSummary]);

  const status = quote ? STATUS_LABELS[quote.status] : null;
  const listsContainingSymbol = useMemo(
    () => new Set(lists.filter((list) => list.symbols.includes(symbol)).map((l) => l.id)),
    [lists, symbol],
  );

  return (
    <div className={styles.overlay} role="dialog" aria-label={`${symbol} details`}>
      <div className={styles.overlayCard}>
        <button type="button" className={styles.closeButton} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>

        <div className={styles.overlayScroll}>
        {loadingQuote ? <p className={styles.muted}>Loading {symbol}…</p> : null}
        {quoteError ? <p className={styles.pinError}>{quoteError}</p> : null}

        {quote ? (
          <>
            <div className={styles.detailHeader}>
              <div>
                <h2>{quote.symbol}</h2>
                <p className={styles.muted}>
                  {quote.name}
                  {quote.exchange ? ` · ${quote.exchange}` : ''}
                </p>
              </div>
              {status ? (
                <span className={`${styles.statusPill} ${styles[status.className]}`}>
                  {status.label}
                </span>
              ) : null}
            </div>

            <div className={styles.livePriceRow}>
              <span className={styles.livePrice}>
                {formatPrice(quote.livePrice, quote.currency)}
              </span>
              <span className={percentClassName(liveChangePercent(quote))}>
                {formatPercent(liveChangePercent(quote))}{' '}
                {quote.status === 'pre-market'
                  ? 'pre-market'
                  : quote.status === 'after-hours'
                    ? 'after-hours'
                    : 'today'}
              </span>
            </div>

            <div className={styles.statGrid}>
              <div>
                <span className={styles.statLabel}>Prev Close</span>
                <span>{formatPrice(quote.previousClose, quote.currency)}</span>
              </div>
              <div>
                <span className={styles.statLabel}>Regular Price</span>
                <span>{formatPrice(quote.regularMarketPrice, quote.currency)}</span>
              </div>
              {quote.status === 'pre-market' ? (
                <div>
                  <span className={styles.statLabel}>Pre-Market</span>
                  <span>
                    {formatPrice(quote.preMarketPrice, quote.currency)}{' '}
                    <small className={percentClassName(quote.preMarketChangePercent)}>
                      {formatPercent(quote.preMarketChangePercent)}
                    </small>
                  </span>
                </div>
              ) : null}
              {quote.status === 'after-hours' ? (
                <div>
                  <span className={styles.statLabel}>After-Hours</span>
                  <span>
                    {formatPrice(quote.postMarketPrice, quote.currency)}{' '}
                    <small className={percentClassName(quote.postMarketChangePercent)}>
                      {formatPercent(quote.postMarketChangePercent)}
                    </small>
                  </span>
                </div>
              ) : null}
              <div>
                <span className={styles.statLabel}>P/E (trailing)</span>
                <span>
                  {typeof quote.trailingPE === 'number' ? quote.trailingPE.toFixed(2) : '—'}
                </span>
              </div>
              <div>
                <span className={styles.statLabel}>Dividend Yield (trailing)</span>
                <span>
                  {typeof quote.dividendYieldPercent === 'number'
                    ? `${quote.dividendYieldPercent.toFixed(2)}%`
                    : '—'}
                </span>
              </div>
            </div>

            <div className={styles.chartRanges} role="group" aria-label="Chart time range">
              {CHART_RANGES.map(([range, label]) => (
                <button type="button" key={range} aria-pressed={chartRange === range}
                  className={chartRange === range ? styles.rangeActive : styles.rangeButton}
                  onClick={() => {
                    setHistoryPoints(null);
                    setHistoryError(false);
                    setChartRange(range);
                  }}>
                  {label}
                </button>
              ))}
            </div>
            {chartRange === 'today' ? (
              chartPoints ? (
                <IntradayChart points={chartPoints} previousClose={chartMeta?.previousClose ?? quote.previousClose} />
              ) : <p className={styles.muted}>Loading chart…</p>
            ) : historyError ? <p className={styles.muted}>Could not load this chart.</p>
              : historyPoints === null ? <p className={styles.muted}>Loading chart…</p>
              : <HistoricalChart points={historyPoints} />}


            {valuationInfo ? <ValuationDetail info={valuationInfo} /> : null}

            <div className={styles.newsSection}>
              <span className={styles.statLabel}>What changed?</span>
              {newsFailed ? <p className={styles.muted}>Visit comparison unavailable while news is offline.</p>
                : !visitSummary ? <p className={styles.muted}>Checking changes…</p>
                : visitSummary.firstVisit ? <p className={styles.muted}>First visit saved. Changes will appear next time.</p>
                : <>
                  <p className={styles.muted}>Since {new Date(visitSummary.visitedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</p>
                  {visitSummary.priceChange !== null && Math.abs(visitSummary.priceChange) >= 0.5 ? (
                    <p className={percentClassName(visitSummary.priceChange)}>Price {formatPercent(visitSummary.priceChange)} since your last visit.</p>
                  ) : null}
                  {visitSummary.earningsChanged ? <p>Reported earnings date updated to {formatEarningsDates(quote)}.</p> : null}
                  {changeBullets?.length ? (
                    <ul className={styles.digestList}>{changeBullets.map((bullet, i) => <li key={i}>{bullet}</li>)}</ul>
                  ) : null}
                  {visitSummary.newArticles.length ? <NewsFeed articles={visitSummary.newArticles} /> : null}
                  {!(visitSummary.priceChange !== null && Math.abs(visitSummary.priceChange) >= 0.5) &&
                    !visitSummary.earningsChanged && !visitSummary.newArticles.length
                    ? <p className={styles.muted}>No notable changes found.</p> : null}
                  <p className={styles.muted}>Headlines cover recent days.</p>
                </>}
            </div>

            <div className={styles.newsSection}>
              <span className={styles.statLabel}>Latest News</span>
              <NewsFeed articles={newsArticles} emptyText="No recent news found." />
            </div>

            <div className={styles.saveSection}>
              <span className={styles.statLabel}>Save to a list</span>
              <div className={styles.listChips}>
                {lists.map((list) => (
                  <button
                    type="button"
                    key={list.id}
                    className={`${styles.listChip} ${
                      listsContainingSymbol.has(list.id) ? styles.listChipActive : ''
                    }`}
                    onClick={() => onSaveToggle(list.id, symbol)}
                  >
                    {listsContainingSymbol.has(list.id) ? '✓ ' : ''}
                    {list.name}
                  </button>
                ))}
              </div>
              <form
                className={styles.newListForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  const name = newListName.trim();
                  if (!name) return;
                  onNewList(name, symbol);
                  setNewListName('');
                }}
              >
                <input
                  type="text"
                  placeholder="New list name"
                  value={newListName}
                  onChange={(event) => setNewListName(event.target.value)}
                />
                <button type="submit" disabled={!newListName.trim()}>
                  + Create &amp; save
                </button>
              </form>
            </div>
          </>
        ) : null}
        </div>
      </div>
    </div>
  );
}

function MiniSparkline({ points, previousClose }) {
  const width = 90;
  const height = 28;

  if (!points || points.length < 2) {
    return <span className={styles.muted}>—</span>;
  }

  const prices = points.map((point) => point.price);
  if (typeof previousClose === 'number') {
    prices.push(previousClose);
  }
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const span = Math.max(maxPrice - minPrice, maxPrice * 0.002 || 0.5);
  const yFor = (price) => height - ((price - minPrice) / span) * height;
  const xFor = (index) => (index / (points.length - 1)) * width;

  const segments = splitIntoSessionSegments(points);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={styles.sparkline}
      role="img"
      aria-label="Intraday trend"
    >
      {segments.map((segment, index) => {
        const path = segment.points
          .map((point, pointIndex) => {
            const globalIndex = points.indexOf(point);
            const command = pointIndex === 0 ? 'M' : 'L';
            return `${command}${xFor(globalIndex)},${yFor(point.price)}`;
          })
          .join(' ');
        return (
          <path
            // eslint-disable-next-line react/no-array-index-key
            key={`${segment.session}-${index}`}
            d={path}
            fill="none"
            stroke={sessionColor(segment.session)}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })}
    </svg>
  );
}

function ListsOverview({ lists, onOpen, onCreate }) {
  const [name, setName] = useState('');

  return (
    <div className={styles.section}>
      <form
        className={styles.newListForm}
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!trimmed) return;
          onCreate(trimmed);
          setName('');
        }}
      >
        <input
          type="text"
          placeholder="New list name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" disabled={!name.trim()}>
          + New list
        </button>
      </form>

      {lists.length === 0 ? (
        <p className={styles.muted}>No lists yet. Create one above, or save a stock to a new list from Markets.</p>
      ) : (
        <div className={styles.listChips}>
          {lists.map((list) => (
            <button
              type="button"
              key={list.id}
              className={styles.listChip}
              onClick={() => onOpen(list.id)}
            >
              {list.name} ({list.symbols.length})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ListDetail({
  list,
  lists,
  onSelectList,
  onBack,
  onRemoveSymbol,
  onDeleteList,
  onOpenSymbol,
  onAddSymbol,
  onSetRefs,
}) {
  const [quotes, setQuotes] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [addValue, setAddValue] = useState('');
  const [manualSort, setManualSort] = useState(null);
  const [charts, setCharts] = useState({});
  const [refUiState, setRefUiState] = useState({});
  const [columnOrder, setColumnOrder] = useState(() => loadColumnOrder());
  const [reorderMode, setReorderMode] = useState(false);
  const refreshTimer = useRef(null);
  const refCellNodes = useRef({});

  // A hidden extended-hours column shouldn't count as a neighbor when reordering -
  // skip past it to the next column that's actually on screen.
  const isColumnVisible = (key) => {
    if (key === 'preMkt') return showPreMkt;
    if (key === 'afterHrs') return showAfterHrs;
    return true;
  };

  const moveColumn = (key, direction) => {
    setColumnOrder((previous) => {
      const index = previous.indexOf(key);
      if (index === -1) return previous;
      let target = index + direction;
      while (target >= 0 && target < previous.length && !isColumnVisible(previous[target])) {
        target += direction;
      }
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[target]] = [next[target], next[index]];
      saveColumnOrder(next);
      return next;
    });
  };

  // Close an unconfirmed Ref "Edit" button when the user taps/clicks anywhere
  // else, instead of leaving it stuck open.
  useEffect(() => {
    const confirmSymbols = Object.keys(refUiState).filter(
      (symbol) => refUiState[symbol] === 'confirm',
    );
    if (!confirmSymbols.length) return undefined;

    const handlePointerDown = (event) => {
      setRefUiState((previous) => {
        let changed = false;
        const next = { ...previous };
        confirmSymbols.forEach((symbol) => {
          const node = refCellNodes.current[symbol];
          if (next[symbol] === 'confirm' && (!node || !node.contains(event.target))) {
            delete next[symbol];
            changed = true;
          }
        });
        return changed ? next : previous;
      });
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [refUiState]);

  // All US-listed stocks share one market clock, so any loaded quote tells us
  // the session everyone is currently in.
  const currentStatus = Object.values(quotes).find(Boolean)?.status || null;
  const showPreMkt = currentStatus === 'pre-market';
  const showAfterHrs = currentStatus === 'after-hours';

  // Default to sorting by whichever session is live (or most recently was),
  // ascending, until the user picks a column themselves.
  const defaultSortKey = showPreMkt ? 'preMkt' : showAfterHrs ? 'afterHrs' : 'today';
  const sort = manualSort || { key: defaultSortKey, direction: 'asc' };

  const toggleSort = (key) => {
    setManualSort((previous) => {
      const base = previous || { key: defaultSortKey, direction: 'asc' };
      return base.key === key
        ? { key, direction: base.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' };
    });
  };

  const sortedSymbols = useMemo(() => {
    if (!sort.key) {
      return list.symbols;
    }

    const column = SORTABLE_COLUMNS.find((c) => c.key === sort.key);
    if (!column) {
      return list.symbols;
    }

    const decorated = list.symbols.map((symbol) => ({
      symbol,
      value: column.get(symbol, quotes[symbol], list.refs),
    }));

    decorated.sort((a, b) => {
      const aMissing = isMissing(a.value);
      const bMissing = isMissing(b.value);
      if (aMissing || bMissing) {
        return aMissing === bMissing ? 0 : aMissing ? 1 : -1;
      }

      const cmp =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value));

      return sort.direction === 'asc' ? cmp : -cmp;
    });

    return decorated.map((d) => d.symbol);
  }, [list.symbols, list.refs, quotes, sort]);

  const symbolColumn = SORTABLE_COLUMNS.find((c) => c.key === 'symbol');
  const orderedColumns = columnOrder
    .map((key) => SORTABLE_COLUMNS.find((c) => c.key === key))
    .filter(Boolean);
  const visibleColumns = [symbolColumn, ...orderedColumns].filter(
    (column) =>
      (column.key !== 'preMkt' || showPreMkt) &&
      (column.key !== 'afterHrs' || showAfterHrs),
  );

  const refresh = useCallback(() => {
    if (!list.symbols.length) {
      setQuotes({});
      return;
    }

    setLoading(true);
    setError('');

    callStocksApi(
      `/api/stocks-quote?symbols=${encodeURIComponent(list.symbols.join(','))}`,
    )
      .then((body) => {
        const next = {};
        (body?.quotes || []).forEach((item) => {
          next[item.symbol] = item;
        });
        setQuotes(next);
      })
      .catch((err) => setError(err.message || 'Could not refresh list.'))
      .finally(() => setLoading(false));
  }, [list.symbols]);

  const loadCharts = useCallback(() => {
    if (!list.symbols.length) {
      setCharts({});
      return;
    }

    callStocksApi(
      `/api/stocks-chart?symbols=${encodeURIComponent(list.symbols.join(','))}`,
    )
      .then((body) => setCharts(body?.charts || {}))
      .catch(() => {});
  }, [list.symbols]);

  useEffect(() => {
    refresh();
    loadCharts();
    refreshTimer.current = window.setInterval(refresh, 30000);
    return () => window.clearInterval(refreshTimer.current);
  }, [refresh, loadCharts]);

  return (
    <div className={styles.section}>
      <div className={styles.listDetailHeader}>
        <button type="button" className={styles.linkButton} onClick={onBack}>
          ← All lists
        </button>
        <h2>{list.name}</h2>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            refresh();
            loadCharts();
          }}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {lists.length > 1 ? (
        <nav className={styles.listSwitches} aria-label="Switch list">
          {lists.map((item) => (
            <button
              type="button"
              key={item.id}
              className={`${styles.listChip} ${item.id === list.id ? styles.listChipActive : ''}`}
              aria-current={item.id === list.id ? 'page' : undefined}
              onClick={() => onSelectList(item.id)}
            >
              {item.name}
            </button>
          ))}
        </nav>
      ) : null}

      <form
        className={styles.newListForm}
        onSubmit={(event) => {
          event.preventDefault();
          const symbol = addValue.trim().toUpperCase();
          if (!symbol) return;
          onAddSymbol(symbol);
          setAddValue('');
        }}
      >
        <input
          type="text"
          placeholder="Add symbol (e.g. MSFT)"
          value={addValue}
          onChange={(event) => setAddValue(event.target.value)}
        />
        <button type="submit" disabled={!addValue.trim()}>
          + Add
        </button>
      </form>

      {error ? <p className={styles.pinError}>{error}</p> : null}

      {list.symbols.length > 0 ? (
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => setReorderMode((previous) => !previous)}
        >
          {reorderMode ? 'Done reordering' : 'Reorder columns'}
        </button>
      ) : null}

      {list.symbols.length === 0 ? (
        <p className={styles.muted}>No symbols in this list yet.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                {visibleColumns.map((column, index) => (
                  <th
                    key={column.key}
                    className={column.key === 'symbol' ? styles.stickyCol : undefined}
                  >
                    {reorderMode && column.key !== 'symbol' ? (
                      <div className={styles.reorderControls}>
                        <button
                          type="button"
                          className={styles.reorderArrow}
                          disabled={index <= 1}
                          onClick={() => moveColumn(column.key, -1)}
                          aria-label={`Move ${column.label} left`}
                        >
                          ◀
                        </button>
                        <span>{column.label}</span>
                        <button
                          type="button"
                          className={styles.reorderArrow}
                          disabled={index >= visibleColumns.length - 1}
                          onClick={() => moveColumn(column.key, 1)}
                          aria-label={`Move ${column.label} right`}
                        >
                          ▶
                        </button>
                      </div>
                    ) : column.sortable === false ? (
                      column.label
                    ) : (
                      <button
                        type="button"
                        className={styles.sortButton}
                        onClick={() => toggleSort(column.key)}
                      >
                        {column.label}
                        {sort.key === column.key ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : ''}
                      </button>
                    )}
                  </th>
                ))}
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {sortedSymbols.map((symbol) => {
                const quote = quotes[symbol];
                const status = quote ? STATUS_LABELS[quote.status] : null;

                const renderCell = (key) => {
                  switch (key) {
                    case 'symbol':
                      return (
                        <td key={key} className={styles.stickyCol}>
                          <button
                            type="button"
                            className={styles.linkButton}
                            onClick={() => onOpenSymbol(symbol)}
                          >
                            {symbol}
                          </button>
                          {quote?.status === 'pre-market' ? (
                            <span className={styles.compactStatusPre}>PRE</span>
                          ) : quote?.status === 'after-hours' ? (
                            <span className={styles.compactStatusPost}>POST</span>
                          ) : quote?.status === 'open' ? (
                            <span className={styles.compactStatusOpen}>OPEN</span>
                          ) : status ? (
                            <span
                              className={`${styles.statusDotLabel} ${styles[status.className]}`}
                            >
                              {status.label}
                            </span>
                          ) : null}
                        </td>
                      );
                    case 'price':
                      return (
                        <td key={key}>
                          {quote ? formatPrice(quote.livePrice, quote.currency) : '…'}
                        </td>
                      );
                    case 'trend':
                      return (
                        <td key={key}>
                          <MiniSparkline
                            points={charts[symbol]?.points}
                            previousClose={charts[symbol]?.previousClose}
                          />
                        </td>
                      );
                    case 'ref':
                      return (
                        <td
                          key={key}
                          ref={(node) => {
                            refCellNodes.current[symbol] = node;
                          }}
                        >
                          {refUiState[symbol] === 'editing' ? (
                            <input
                              type="text"
                              inputMode="decimal"
                              className={styles.refInput}
                              autoFocus
                              defaultValue={list.refs?.[symbol] ?? ''}
                              placeholder="—"
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') event.target.blur();
                              }}
                              onBlur={(event) => {
                                const raw = event.target.value.trim();
                                const value = Number(raw);
                                if (raw && Number.isFinite(value)) {
                                  onSetRefs({ [symbol]: value });
                                } else if (!raw && symbol in (list.refs || {})) {
                                  onSetRefs({ [symbol]: undefined });
                                }
                                setRefUiState((previous) => {
                                  const next = { ...previous };
                                  delete next[symbol];
                                  return next;
                                });
                              }}
                            />
                          ) : refUiState[symbol] === 'confirm' ? (
                            <button
                              type="button"
                              className={styles.refEditButton}
                              onClick={() =>
                                setRefUiState((previous) => ({ ...previous, [symbol]: 'editing' }))
                              }
                            >
                              Edit
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={styles.refLockedValue}
                              onClick={() =>
                                setRefUiState((previous) => ({ ...previous, [symbol]: 'confirm' }))
                              }
                            >
                              {typeof list.refs?.[symbol] === 'number' ? list.refs[symbol] : '—'}
                            </button>
                          )}
                        </td>
                      );
                    case 'refPercent':
                      return (
                        <td
                          key={key}
                          className={percentClassName(refToPercent(quote, list.refs?.[symbol]))}
                        >
                          {formatPercent(refToPercent(quote, list.refs?.[symbol]))}
                        </td>
                      );
                    case 'regPrice':
                      return (
                        <td key={key}>
                          {quote ? formatPrice(quote.regularMarketPrice, quote.currency) : '…'}
                        </td>
                      );
                    case 'today':
                      return (
                        <td
                          key={key}
                          className={quote ? percentClassName(regularSessionPercent(quote)) : ''}
                        >
                          {quote ? formatPercent(regularSessionPercent(quote)) : '…'}
                        </td>
                      );
                    case 'preMkt':
                      return (
                        <td
                          key={key}
                          className={quote ? percentClassName(quote.preMarketChangePercent) : ''}
                        >
                          {quote && typeof quote.preMarketPrice === 'number'
                            ? `${formatPrice(quote.preMarketPrice, quote.currency)} (${formatPercent(
                                quote.preMarketChangePercent,
                              )})`
                            : '—'}
                        </td>
                      );
                    case 'afterHrs':
                      return (
                        <td
                          key={key}
                          className={quote ? percentClassName(quote.postMarketChangePercent) : ''}
                        >
                          {quote && typeof quote.postMarketPrice === 'number'
                            ? `${formatPrice(quote.postMarketPrice, quote.currency)} (${formatPercent(
                                quote.postMarketChangePercent,
                              )})`
                            : '—'}
                        </td>
                      );
                    case 'prevClose':
                      return (
                        <td key={key}>
                          {quote ? formatPrice(quote.previousClose, quote.currency) : '…'}
                        </td>
                      );
                    case 'pe':
                      return (
                        <td key={key}>
                          {quote && typeof quote.trailingPE === 'number'
                            ? quote.trailingPE.toFixed(2)
                            : '—'}
                        </td>
                      );
                    case 'earnings':
                      return <td key={key}>{quote ? formatEarningsDates(quote) : '…'}</td>;
                    case 'divYield':
                      return (
                        <td key={key}>
                          {quote && typeof quote.dividendYieldPercent === 'number'
                            ? `${quote.dividendYieldPercent.toFixed(2)}%`
                            : '—'}
                        </td>
                      );
                    default:
                      return <td key={key} />;
                  }
                };

                return (
                  <tr key={symbol}>
                    {visibleColumns.map((column) => renderCell(column.key))}
                    <td>
                      <button
                        type="button"
                        className={styles.removeButton}
                        onClick={() => onRemoveSymbol(symbol)}
                        aria-label={`Remove ${symbol}`}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <button type="button" className={styles.dangerLink} onClick={onDeleteList}>
        Delete this list
      </button>
    </div>
  );
}

export default function StockTrackerPage() {
  const [authState, setAuthState] = useState('checking');
  const [tab, setTab] = useState('lookup');
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [focusedSymbol, setFocusedSymbol] = useState(null);
  const [lists, setLists] = useState(() => readLists());
  const [activeListId, setActiveListId] = useState(null);
  const [serverSyncReady, setServerSyncReady] = useState(false);
  const skipNextServerPush = useRef(true);
  const [globalNews, setGlobalNews] = useState(null);
  const [truthPosts, setTruthPosts] = useState([]);
  const [watchlistNews, setWatchlistNews] = useState(null);
  const [newsDigest, setNewsDigest] = useState(null);
  const [aiNewsDigest, setAiNewsDigest] = useState(null);
  const [aiNewsArticles, setAiNewsArticles] = useState(null);
  const [valuations, setValuations] = useState(null);
  const [economicEvents, setEconomicEvents] = useState(null);
  const [calendarError, setCalendarError] = useState(false);

  const allTickers = useMemo(
    () => [...new Set(lists.flatMap((list) => list.symbols))],
    [lists],
  );
  const allTickersKey = allTickers.join(',');

  useEffect(() => {
    let cancelled = false;
    callStocksApi('/api/stocks-session')
      .then((body) => {
        if (!cancelled) setAuthState(body?.authenticated ? 'in' : 'out');
      })
      .catch(() => {
        if (!cancelled) setAuthState('out');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Stocks';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      document.title = previousTitle;
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    writeLists(lists);
  }, [lists]);

  // One-time server sync on login: if the server already has saved lists,
  // they're the source of truth (replaces this device's local copy). If the
  // server has never been saved to, push this device's current local lists
  // up once - this is what migrates a phone's existing data to the server
  // the first time server storage is available.
  useEffect(() => {
    if (authState !== 'in') return undefined;
    let cancelled = false;

    callStocksApi('/api/stocks-data')
      .then((body) => {
        if (cancelled) return;
        if (Array.isArray(body?.lists)) {
          skipNextServerPush.current = true;
          setLists(body.lists);
        } else if (lists.length) {
          callStocksApi('/api/stocks-data', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lists }),
          }).catch(() => {});
        }
        setServerSyncReady(true);
      })
      .catch(() => {
        if (!cancelled) setServerSyncReady(true);
      });

    return () => {
      cancelled = true;
    };
    // Runs once per login, not on every `lists` change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  // After the initial sync above, push any further local change up to the
  // server too, so edits made here show up on other devices.
  useEffect(() => {
    if (!serverSyncReady) return;
    if (skipNextServerPush.current) {
      skipNextServerPush.current = false;
      return;
    }
    callStocksApi('/api/stocks-data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lists }),
    }).catch(() => {});
  }, [lists, serverSyncReady]);

  useEffect(() => {
    if (authState !== 'in') return;
    let cancelled = false;
    setCalendarError(false);
    setEconomicEvents(null);
    callStocksApi('/api/stocks-news?calendar=1')
      .then((body) => { if (!cancelled) setEconomicEvents(body?.events || []); })
      .catch(() => { if (!cancelled) setCalendarError(true); });
    return () => { cancelled = true; };
  }, [authState]);

  useEffect(() => {
    if (authState !== 'in') return undefined;
    let cancelled = false;
    const refresh = () => {
      callStocksApi('/api/stocks-news?truth=1')
        .then(body => { if (!cancelled) setTruthPosts(body?.posts || []); })
        .catch(() => { if (!cancelled) setTruthPosts([]); });
    };
    refresh();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = window.setInterval(refreshWhenVisible, 60 * 1000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [authState]);

  useEffect(() => {
    if (authState !== 'in') return;
    let cancelled = false;
    setGlobalNews(null);
    callStocksApi('/api/stocks-news?global=1')
      .then((body) => {
        if (!cancelled) setGlobalNews(body?.articles || []);
      })
      .catch(() => {
        if (!cancelled) setGlobalNews([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authState]);

  useEffect(() => {
    if (authState !== 'in') return;
    if (!allTickers.length) {
      setWatchlistNews([]);
      return undefined;
    }
    let cancelled = false;
    setWatchlistNews(null);
    callStocksApi(`/api/stocks-news?symbols=${encodeURIComponent(allTickersKey)}`)
      .then((body) => {
        if (!cancelled) setWatchlistNews(body?.articles || []);
      })
      .catch(() => {
        if (!cancelled) setWatchlistNews([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authState, allTickersKey]);

  useEffect(() => {
    if (authState !== 'in') return undefined;
    let cancelled = false;
    setNewsDigest(null);
    callStocksApi(`/api/stocks-news?digest=1&symbols=${encodeURIComponent(allTickersKey)}`)
      .then((body) => {
        if (!cancelled) setNewsDigest(body?.bullets || []);
      })
      .catch(() => {
        if (!cancelled) setNewsDigest([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authState, allTickersKey]);

  useEffect(() => {
    if (authState !== 'in') return undefined;
    let cancelled = false;
    setAiNewsDigest(null);
    setAiNewsArticles(null);
    callStocksApi('/api/stocks-news?ai=1')
      .then((body) => {
        if (cancelled) return;
        setAiNewsDigest(body?.bullets || []);
        setAiNewsArticles(body?.articles || []);
      })
      .catch(() => {
        if (cancelled) return;
        setAiNewsDigest([]);
        setAiNewsArticles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authState]);

  useEffect(() => {
    if (authState !== 'in') return undefined;
    let cancelled = false;
    callStocksApi('/api/stocks-data?valuations=1')
      .then((body) => {
        if (!cancelled) setValuations(body);
      })
      .catch(() => {
        if (!cancelled) setValuations({ opportunities: [], overvalued: [], generatedAt: null, loadError: true });
      });
    return () => {
      cancelled = true;
    };
  }, [authState]);

  const watchedSymbols = useMemo(() => new Set(allTickers), [allTickers]);

  // Stocks already on one of the user's lists float to the top of each
  // section, so they're easy to spot - stable sort keeps everything else in
  // its original (strength-ranked) order.
  const sortByWatched = useCallback(
    (items) =>
      [...(items || [])].sort((a, b) => {
        const aWatched = watchedSymbols.has(a.symbol) ? 1 : 0;
        const bWatched = watchedSymbols.has(b.symbol) ? 1 : 0;
        return bWatched - aWatched;
      }),
    [watchedSymbols],
  );

  const valuationLookup = useMemo(() => {
    const lookup = {};
    (valuations?.overvalued || []).forEach((item) => { lookup[item.symbol] = { ...item, kind: 'overvalued' }; });
    (valuations?.opportunities || []).forEach((item) => { lookup[item.symbol] = { ...item, kind: 'opportunity' }; });
    return lookup;
  }, [valuations]);

  const valuationWarnings = useMemo(() => getValuationWarnings(valuations), [valuations]);

  const sortedOpportunities = useMemo(
    () => sortByWatched(valuations?.opportunities),
    [valuations, sortByWatched],
  );
  const sortedOvervalued = useMemo(
    () => sortByWatched(valuations?.overvalued),
    [valuations, sortByWatched],
  );

  const handleLookup = (event) => {
    event.preventDefault();
    const query = searchInput.trim();
    if (!query) return;

    setSearching(true);
    setSearchError('');
    setSearchResults(null);

    callStocksApi(`/api/stocks-search?q=${encodeURIComponent(query)}`)
      .then((body) => {
        const matches = body?.matches || [];
        const exactMatch = matches.find(
          (match) => match.symbol.toUpperCase() === query.toUpperCase(),
        );

        if (exactMatch) {
          openSymbolFromSearch(exactMatch.symbol);
        } else if (matches.length === 1) {
          openSymbolFromSearch(matches[0].symbol);
        } else if (matches.length === 0) {
          setSearchError(`No matches found for "${query}".`);
        } else {
          setSearchResults(matches);
        }
      })
      .catch((err) => setSearchError(err.message || 'Search failed.'))
      .finally(() => setSearching(false));
  };

  const openSymbolFromSearch = (symbol) => {
    setSearchResults(null);
    setSearchError('');
    setFocusedSymbol(symbol);
  };

  const toggleSymbolInList = (listId, symbol) => {
    setLists((previous) =>
      previous.map((list) => {
        if (list.id !== listId) return list;
        const has = list.symbols.includes(symbol);
        return {
          ...list,
          symbols: has
            ? list.symbols.filter((item) => item !== symbol)
            : [...list.symbols, symbol],
        };
      }),
    );
  };

  const createListWithSymbol = (name, symbol) => {
    const id = `list-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setLists((previous) => [
      ...previous,
      { id, name, symbols: symbol ? [symbol] : [], refs: {} },
    ]);
    return id;
  };

  const setRefsForList = (listId, patch) => {
    setLists((previous) =>
      previous.map((list) => {
        if (list.id !== listId) return list;
        const nextRefs = { ...list.refs, ...patch };
        Object.keys(nextRefs).forEach((key) => {
          if (nextRefs[key] === undefined) delete nextRefs[key];
        });
        return { ...list, refs: nextRefs };
      }),
    );
  };

  const activeList = lists.find((list) => list.id === activeListId) || null;

  const wrappedDetailProps = {
    lists,
    onSaveToggle: toggleSymbolInList,
    onNewList: (name, symbol) => createListWithSymbol(name, symbol),
    onClose: () => setFocusedSymbol(null),
  };

  if (authState === 'checking') {
    return <div className={styles.page} />;
  }

  if (authState === 'out') {
    return (
      <div className={styles.page}>
        <PasscodeGate onLoggedIn={() => setAuthState('in')} />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Stocks</h1>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            callStocksApi('/api/stocks-logout', { method: 'POST' }).finally(() =>
              setAuthState('out'),
            );
          }}
        >
          Lock
        </button>
      </header>

      <nav className={styles.tabs}>
        <button
          type="button"
          className={tab === 'lookup' ? styles.tabActive : styles.tab}
          onClick={() => setTab('lookup')}
        >
          Markets
        </button>
        <button
          type="button"
          className={tab === 'lists' ? styles.tabActive : styles.tab}
          onClick={() => {
            setTab('lists');
            setActiveListId(null);
          }}
        >
          My Lists
        </button>
        <button
          type="button"
          className={tab === 'ai-news' ? styles.tabActive : styles.tab}
          onClick={() => setTab('ai-news')}
        >
          AI News
        </button>
        <button
          type="button"
          className={tab === 'valuations' ? styles.tabActive : styles.tab}
          onClick={() => setTab('valuations')}
        >
          Valuations
        </button>
      </nav>

      {tab === 'lookup' ? (
        <div className={styles.section}>
          <form className={styles.searchForm} onSubmit={handleLookup}>
            <input
              type="text"
              placeholder="Ticker or company name, e.g. AAPL or Apple"
              value={searchInput}
              onChange={(event) => {
                setSearchInput(event.target.value);
                setSearchResults(null);
                setSearchError('');
              }}
            />
            <button type="submit" disabled={searching || !searchInput.trim()}>
              {searching ? 'Searching…' : 'Look up'}
            </button>
          </form>

          {searchError ? <p className={styles.pinError}>{searchError}</p> : null}

          {searchResults ? (
            <div className={styles.searchResults}>
              {searchResults.map((match) => (
                <button
                  type="button"
                  key={match.symbol}
                  className={styles.searchResultItem}
                  onClick={() => openSymbolFromSearch(match.symbol)}
                >
                  <strong>{match.symbol}</strong>
                  <span className={styles.muted}>
                    {match.name}
                    {match.exchange ? ` · ${match.exchange}` : ''}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'lookup' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Today's Key Takeaways</h2>
          <p className={styles.muted}>
            The handful of stories actually worth knowing about - big market-wide
            drivers, or big moves in your watchlist tickers.
          </p>
          {truthPosts.length > 0 || newsDigest?.length ? (
            <ul className={styles.digestList}>
              {truthPosts.map(post => (
                <li key={'truth-' + post.id}>
                  <strong>Trump · Truth Social · {new Date(post.publishedAt).toLocaleDateString('en-US', {
                    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Sao_Paulo',
                  })}</strong>{' '}
                  <a href={post.url} target="_blank" rel="noopener noreferrer">{post.summary}</a>
                </li>
              ))}
              {(newsDigest || []).map((bullet, index) => <li key={index}>{bullet}</li>)}
            </ul>
          ) : newsDigest === null ? (
            <p className={styles.muted}>Summarizing today's news…</p>
          ) : <p className={styles.muted}>Nothing stands out right now.</p>}
        </div>
      ) : null}

      {tab === 'lookup' && truthPosts.length > 0 ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Social Media</h2>
          <p className={styles.muted}>Highest priority · Trump’s market mentions from the last 72 hours, via Trump’s Truth.</p>
          <ul className={styles.newsList}>
            {truthPosts.map(post => (
              <li key={post.id}>
                <a className={styles.newsLink} href={post.url} target="_blank" rel="noopener noreferrer">
                  {post.summary}
                </a>
                <span className={styles.newsMeta}>
                  {post.type === 'repost' ? 'Repost · ' : post.type === 'quote' ? 'Quote post · ' : ''}
                  {formatRelativeTime(post.publishedAt)} · Truth Social
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === 'lookup' ? (
        <details className={styles.calendar}>
          <summary>Upcoming Economic Events · 30 days</summary>
          <p className={styles.muted}>US releases in Eastern time. Impact reflects typical market sensitivity.</p>
          {calendarError ? <p className={styles.muted}>Could not load the calendar.</p> : economicEvents === null ? (
            <p className={styles.muted}>Loading events…</p>
          ) : economicEvents.length === 0 ? <p className={styles.muted}>No scheduled events found.</p> : (
            <ul className={styles.calendarList}>
              {economicEvents.map((item) => (
                <li key={`${item.date}-${item.name}`}>
                  <div className={styles.calendarTitle}>
                    <a href={item.url} target="_blank" rel="noreferrer">{item.name}</a>
                    <span className={item.impact === 'Very high' ? styles.impactVeryHigh : styles.impactHigh}>{item.impact} impact</span>
                  </div>
                  <span className={styles.muted}>{new Date(item.date + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} · {item.time} ET · {item.source}</span>
                  <p>{item.explanation}</p>
                </li>
              ))}
            </ul>
          )}
        </details>
      ) : null}

      {tab === 'lookup' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Global Market News</h2>
          <p className={styles.muted}>
            Top headlines from the S&amp;P 500, Dow, and Nasdaq - big market drivers
            like Fed moves, jobs reports, and inflation data, from the last 36 hours.
          </p>
          <NewsFeed articles={globalNews} emptyText="No market-moving news in the last 36 hours." />
        </div>
      ) : null}

      {tab === 'lookup' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Your Tickers' News</h2>
          <p className={styles.muted}>
            {allTickers.length
              ? `News from the last 36 hours for the ${allTickers.length} ticker${
                  allTickers.length === 1 ? '' : 's'
                } across your lists.`
              : 'Save some tickers to a list to see their news here.'}
          </p>
          <NewsFeed
            articles={watchlistNews}
            emptyText="No recent news for your tickers in the last 36 hours."
            showTickerBadges
          />
        </div>
      ) : null}

      {tab === 'lists' && !activeList ? (
        <ListsOverview
          lists={lists}
          onOpen={setActiveListId}
          onCreate={(name) => createListWithSymbol(name, null)}
        />
      ) : null}

      {tab === 'lists' && activeList ? (
        <ListDetail
          key={activeList.id}
          list={activeList}
          lists={lists}
          onSelectList={setActiveListId}
          onBack={() => setActiveListId(null)}
          onRemoveSymbol={(symbol) => toggleSymbolInList(activeList.id, symbol)}
          onDeleteList={() => {
            setLists((previous) => previous.filter((l) => l.id !== activeList.id));
            setActiveListId(null);
          }}
          onOpenSymbol={setFocusedSymbol}
          onSetRefs={(patch) => setRefsForList(activeList.id, patch)}
          onAddSymbol={(symbol) => {
            if (!activeList.symbols.includes(symbol)) {
              toggleSymbolInList(activeList.id, symbol);
            }
          }}
        />
      ) : null}

      {tab === 'ai-news' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Today's Biggest AI News</h2>
          <p className={styles.muted}>
            The handful of AI developments that actually matter - major model
            releases, big funding or acquisition news, and significant
            regulatory moves - from major labs, tech outlets, and AI
            newsletters/commentators.
          </p>
          {aiNewsDigest?.length ? (
            <ul className={styles.digestList}>
              {aiNewsDigest.map((item, index) => (
                <li key={index}>
                  {item.summary}{' '}
                  {item.link ? (
                    <a href={item.link} target="_blank" rel="noopener noreferrer">
                      ({item.publisher || 'source'})
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : aiNewsDigest === null ? (
            <p className={styles.muted}>Summarizing today's AI news…</p>
          ) : (
            <p className={styles.muted}>Nothing stands out right now.</p>
          )}
        </div>
      ) : null}

      {tab === 'ai-news' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>All AI Headlines</h2>
          <p className={styles.muted}>
            From major AI labs and tech companies (The Verge, Ars Technica,
            Wired, OpenAI, Google, Google AI, MIT Technology Review, Meta,
            Microsoft, Nvidia) and well-known AI newsletters/commentators
            (Rowan Cheung, Ben's Bites, TLDR AI, Jack Clark, Latent Space,
            Simon Willison, Sam Altman, Zvi Mowshowitz, Gary Marcus, Ethan
            Mollick) - recency varies by how often each one actually posts.
          </p>
          <NewsFeed articles={aiNewsArticles} emptyText="No recent AI headlines found." />
        </div>
      ) : null}

      {tab === 'valuations' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Opportunities</h2>
          <p className={styles.muted}>
            S&amp;P 500 stocks that currently look like genuine opportunities the
            way Warren Buffett and Charlie Munger would judge them: a real
            moat, consistent quality, and an actual margin of safety in the
            price - not just a statistically low P/E. Nothing middle-of-the-road
            is shown. Click any stock for what the company does and its
            bull and bear case.
          </p>
          <ValuationStatus valuations={valuations} warnings={valuationWarnings} />
          {valuations === null ? (
            <p className={styles.muted}>Loading…</p>
          ) : valuations.generatedAt == null ? (
            <p className={styles.muted}>
              No analysis yet - the first daily scan hasn't run. Check back after it does.
            </p>
          ) : valuations.opportunities?.length ? (
            <div className={styles.valuationList}>
              {sortedOpportunities.map((item) => (
                <button
                  type="button"
                  key={item.symbol}
                  className={styles.valuationCard}
                  onClick={() => openSymbolFromSearch(item.symbol)}
                >
                  <div className={styles.valuationCardHeader}>
                    <strong>{item.symbol}</strong>
                    <span className={styles.muted}>{item.name}</span>
                    {item.sector ? (
                      <span className={styles.sectorBadge}>
                        {item.sector}{item.industry ? ` · ${item.industry}` : ''}
                      </span>
                    ) : null}
                    {watchedSymbols.has(item.symbol) ? (
                      <span className={styles.watchedBadge}>On your lists</span>
                    ) : null}
                    {item.price != null ? <span>${item.price.toFixed(2)}</span> : null}
                  </div>
                  <div className={styles.valuationCardStats}>
                    {item.trailingPE != null ? <span>P/E {item.trailingPE.toFixed(1)}</span> : null}
                    {item.roe != null ? <span>ROE {formatFractionPercent(item.roe)}</span> : null}
                    {item.marginOfSafety > 0 ? <span>{formatFractionPercent(item.marginOfSafety)} below no-growth floor</span> : null}
                  </div>
                  {item.business ? <p className={styles.valuationBusiness}>{item.business}</p> : null}
                  <p>{item.thesis}</p>
                  {item.decisionReason ? (
                    <p className={styles.valuationDecision}>
                      <strong>Would they buy now? Yes.</strong> {item.decisionReason}
                    </p>
                  ) : null}
                  {item.dataGaps?.length ? (
                    <p className={styles.gapNote}>
                      ⚠ {item.dataGaps.length} data gap{item.dataGaps.length === 1 ? '' : 's'} - open for details
                    </p>
                  ) : null}
                  <span className={styles.valuationMore}>View bull &amp; bear case →</span>
                </button>
              ))}
            </div>
          ) : (
            <p className={styles.muted}>
              Nothing clears the bar right now - that's expected in an expensive market.
            </p>
          )}
        </div>
      ) : null}

      {tab === 'valuations' ? (
        <div className={styles.section}>
          <h2 className={styles.newsSectionHeading}>Overvalued</h2>
          <p className={styles.muted}>
            Stocks that currently look priced for a best-case outcome well
            beyond what their fundamentals justify - flagged separately from
            opportunities above.
          </p>
          {valuations === null ? (
            <p className={styles.muted}>Loading…</p>
          ) : valuations.overvalued?.length ? (
            <div className={styles.valuationList}>
              {sortedOvervalued.map((item) => (
                <button
                  type="button"
                  key={item.symbol}
                  className={styles.valuationCard}
                  onClick={() => openSymbolFromSearch(item.symbol)}
                >
                  <div className={styles.valuationCardHeader}>
                    <strong>{item.symbol}</strong>
                    <span className={styles.muted}>{item.name}</span>
                    {item.sector ? (
                      <span className={styles.sectorBadge}>
                        {item.sector}{item.industry ? ` · ${item.industry}` : ''}
                      </span>
                    ) : null}
                    {watchedSymbols.has(item.symbol) ? (
                      <span className={styles.watchedBadge}>On your lists</span>
                    ) : null}
                    {item.price != null ? <span>${item.price.toFixed(2)}</span> : null}
                  </div>
                  <div className={styles.valuationCardStats}>
                    {item.trailingPE != null ? <span>P/E {item.trailingPE.toFixed(1)}</span> : null}
                    {item.roe != null ? <span>ROE {formatFractionPercent(item.roe)}</span> : null}
                  </div>
                  <p>{item.thesis}</p>
                </button>
              ))}
            </div>
          ) : valuations.generatedAt != null ? (
            <p className={styles.muted}>Nothing stands out as conspicuously overvalued right now.</p>
          ) : null}
        </div>
      ) : null}

      {focusedSymbol ? (
        <DetailPanel key={focusedSymbol} symbol={focusedSymbol} valuationInfo={valuationLookup[focusedSymbol] || null} {...wrappedDetailProps} />
      ) : null}
    </div>
  );
}
