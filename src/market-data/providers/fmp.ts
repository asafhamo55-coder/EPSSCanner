import type {
  AnnualRow,
  DataProvider,
  EpsRow,
  NewsItem,
  ValuationSnapshot,
} from '../provider'
import { ProviderError } from '../provider'
import { YahooProvider } from './yahoo'
import { forwardEpsCagr } from '@/lib/derive'
import { db } from '@/lib/db'

// Financial Modeling Prep (https://financialmodelingprep.com) adapter.
//
// Uses FMP's current "stable" API. The old `/api/v3/*` REST routes were
// deprecated on 2025-08-31 — keys issued after that date get a
// "Legacy Endpoint" error — so every call here targets `/stable/*`, which
// takes the symbol as a `?symbol=` query param (not a path segment) and
// returns renamed fields vs the legacy schema.
//
// Endpoints used:
//   /profile?symbol=            → name, currency
//   /earnings?symbol=           → reported + estimated EPS/rev per quarter
//   /quote?symbol=              → price, market cap
//   /ratios-ttm?symbol=         → trailing P/E, margins
//   /key-metrics-ttm?symbol=    → ROIC TTM
//   /analyst-estimates?symbol=&period=annual → forward EPS → forward P/E
//   /income-statement?symbol=&period=annual  → 5-yr revenue / net income
//
// FMP returns split-adjusted historical EPS, so step-3/4 ratios are valid
// without renormalizing. All values are passed through as-is; the calc engine
// (src/lib/signals.ts in the app) owns every formula and edge case.

const BASE = 'https://financialmodelingprep.com/stable'

function apiKey(): string {
  const key = process.env.MARKET_DATA_FMP_API_KEY
  if (!key) {
    throw new Error(
      'MARKET_DATA_FMP_API_KEY is not set — required for the FMP provider. ' +
        'Set MARKET_DATA_PROVIDER=mock for offline dev.',
    )
  }
  return key
}

/** Retry budget for rate limiting. 429 is the one status worth retrying here:
 *  it is explicitly "slow down", not "this request is wrong", and the caller
 *  (ingestAllActive) now issues several of these in parallel, which is what
 *  provokes it. Everything else — 401, 403, 404, 5xx — is passed straight
 *  through, because retrying those just spends the function's remaining
 *  wall-clock to arrive at the same error.
 *
 *  Kept small on purpose. These run inside a 60s serverless function, so the
 *  worst case has to stay bounded: 0.5s + 1s + 2s = 3.5s of sleeping across
 *  three retries, per request that is actually being throttled. */
const RATE_LIMIT_RETRIES = 3
const RATE_LIMIT_BASE_DELAY_MS = 500

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Circuit breaker for an exhausted quota.
 *
 *  Retrying a 429 is right when one request got unlucky and wrong when the
 *  plan's window is simply spent — then EVERY request 429s, each burns its
 *  full retry ladder, and a refresh that would have failed fast instead
 *  spends the whole serverless budget sleeping. That is not hypothetical:
 *  it is how /api/ingest went from failing in 18s to timing out at 60s.
 *
 *  After this many 429s in a row across the process, retrying stops and 429s
 *  surface immediately. Any success resets it, so a genuinely transient
 *  burst does not trip the breaker permanently. Process-wide state is
 *  acceptable here precisely because the quota it models is account-wide. */
const RATE_LIMIT_BREAKER_TRIP = 8
let consecutive429 = 0

/** Hard ceiling on FMP requests per UTC day, enforced in the database (see
 *  migration 0033). The free plan allows 250; 200 leaves room for hand-run
 *  checks against the same key. Since the refresh moved to Yahoo, FMP serves
 *  only the picks' news (~10 requests a day), so this should never bind — it
 *  exists so that no re-run, retry or future change can overrun the plan. */
const FMP_DAILY_BUDGET = 200

/** Takes one unit of today's budget. Fails CLOSED: if the counter cannot be
 *  read, the request is not made — an unknown count is treated as a spent
 *  one, because overrunning the plan is the thing this guards against. */
async function takeBudget(): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10)
  const { data, error } = await db().rpc('take_api_call', {
    p_provider: 'fmp',
    p_day: day,
    p_limit: FMP_DAILY_BUDGET,
  })
  if (error) {
    console.error(`[fmp] budget check failed, not calling FMP: ${error.message}`)
    return false
  }
  return data === true
}

async function get<T>(symbol: string, path: string, params: Record<string, string> = {}): Promise<T> {
  if (!(await takeBudget())) {
    throw new ProviderError(`FMP ${path}: daily budget of ${FMP_DAILY_BUDGET} calls spent`, symbol)
  }
  const url = new URL(`${BASE}${path}`)
  url.searchParams.set('apikey', apiKey())
  url.searchParams.set('symbol', symbol)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)

  let res = await fetch(url, { headers: { accept: 'application/json' } })
  for (
    let attempt = 0;
    res.status === 429 &&
    attempt < RATE_LIMIT_RETRIES &&
    consecutive429 < RATE_LIMIT_BREAKER_TRIP;
    attempt++
  ) {
    // Honour Retry-After when the server sends one — it knows its own window
    // better than exponential backoff guesses — but cap it, since a header
    // asking for 30s is longer than this function is allowed to live.
    const retryAfter = Number(res.headers.get('retry-after'))
    const backoff = RATE_LIMIT_BASE_DELAY_MS * 2 ** attempt
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 2_000)
      : backoff
    await sleep(waitMs)
    res = await fetch(url, { headers: { accept: 'application/json' } })
  }
  if (res.status === 429) {
    consecutive429++
    if (consecutive429 === RATE_LIMIT_BREAKER_TRIP) {
      console.error(
        `[fmp] ${RATE_LIMIT_BREAKER_TRIP} consecutive 429s — quota looks exhausted; ` +
          'no longer retrying rate limits this run',
      )
    }
  } else {
    consecutive429 = 0
  }
  if (!res.ok) {
    throw new ProviderError(`FMP ${path} → ${res.status}`, symbol, res.status)
  }
  const json = await res.json()
  // FMP signals quota / plan / legacy errors as a 200 with an object carrying
  // an "Error Message" instead of the expected array — surface it as a
  // ProviderError so ingest labels the snapshot instead of crashing on shape.
  if (json && !Array.isArray(json) && typeof json === 'object' && 'Error Message' in json) {
    throw new ProviderError(`FMP ${path}: ${(json as { 'Error Message': string })['Error Message']}`, symbol)
  }
  return json as T
}

function toNum(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : (v as number)
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** A P/E is only meaningful with positive earnings; a negative value (loss)
 *  must read as N/A, never a misleading negative ratio (e.g. INTC -193.9). */
function posPe(v: number | null): number | null {
  return v != null && v > 0 ? v : null
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

/** FMP dates are 'YYYY-MM-DD'. Derive a calendar-ish 'YYYYQn' label from the
 *  period-end month. We persist the provider's own period so Q-4 never drifts;
 *  this label is only the human-facing fiscal_period string. */
function fiscalPeriodFromDate(date: string): string {
  const [y, m] = date.split('-').map(Number)
  const q = Math.min(4, Math.max(1, Math.ceil((m || 1) / 3)))
  return `${y}Q${q}`
}

interface FmpEarning {
  date: string
  epsActual: number | null
  epsEstimated: number | null
  revenueActual: number | null
  revenueEstimated: number | null
}

interface FmpProfile {
  companyName?: string
  currency?: string
}

interface FmpRatiosTtm {
  priceToEarningsRatioTTM?: number
  netProfitMarginTTM?: number
  grossProfitMarginTTM?: number
  operatingProfitMarginTTM?: number
}

interface FmpKeyMetricsTtm {
  returnOnInvestedCapitalTTM?: number
}

interface FmpQuote {
  price?: number
  marketCap?: number
}

interface FmpAnnualEstimate {
  date: string // fiscal-year end 'YYYY-MM-DD'
  epsAvg?: number // consensus EPS estimate for that fiscal year
}

interface FmpIncome {
  fiscalYear?: string
  revenue?: number
  netIncome?: number
}

interface FmpNewsItem {
  publishedDate?: string
  publisher?: string
  title?: string
  site?: string
  text?: string
  url?: string
}

export class FmpProvider implements DataProvider {
  async getProfile(symbol: string) {
    const rows = await get<FmpProfile[]>(symbol, '/profile')
    const p = rows[0]
    return { name: p?.companyName ?? null, currency: p?.currency ?? null }
  }

  async getQuarterlyEps(symbol: string, quarters: number): Promise<EpsRow[]> {
    // Pull a generous window so we keep `quarters` actuals AND the forward
    // estimate rows FMP returns ahead of `date = today`.
    const rows = await get<FmpEarning[]>(symbol, '/earnings', {
      limit: String(quarters + 8),
    })
    const t = today()

    const mapped = rows.map<EpsRow>((r) => {
      const isForecast = r.epsActual == null || r.date > t
      return {
        fiscalPeriod: fiscalPeriodFromDate(r.date),
        periodEnd: r.date,
        epsActual: isForecast ? null : toNum(r.epsActual),
        epsEstimate: toNum(r.epsEstimated),
        revenueActual: isForecast ? null : toNum(r.revenueActual),
        revenueEstimate: toNum(r.revenueEstimated),
        isForecast,
      }
    })

    // Newest first from FMP → sort oldest→newest so period_end ordering is
    // monotonic for the window functions downstream.
    mapped.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd))

    const actuals = mapped.filter((m) => !m.isForecast).slice(-quarters)
    const forecasts = mapped.filter((m) => m.isForecast).slice(0, 2)
    return [...actuals, ...forecasts]
  }

  /** Two FMP requests instead of four (and no analyst estimates), plus the
   *  same keyless Yahoo call the full path already makes. Yahoo carries
   *  trailing P/E, forward P/E and PEG, so the only field this cannot fill
   *  is roiTtm, which comes from /key-metrics-ttm and is display-only —
   *  never read by runGates or runFactors. */
  async getValuationLight(symbol: string): Promise<ValuationSnapshot> {
    const [ratios, quotes, yahoo] = await Promise.all([
      get<FmpRatiosTtm[]>(symbol, '/ratios-ttm'),
      get<FmpQuote[]>(symbol, '/quote'),
      new YahooProvider().getValuation(symbol).catch(() => null),
    ])
    const r = ratios[0] ?? {}
    const q = quotes[0] ?? {}
    return {
      asOf: today(),
      price: toNum(q.price),
      trailingPe: posPe(yahoo?.trailingPe ?? toNum(r.priceToEarningsRatioTTM)),
      forwardPe: posPe(yahoo?.forwardPe ?? null),
      peg5yr: posPe(yahoo?.peg5yr ?? null),
      epsCagr5yrEst: null,
      netMarginTtm: toNum(r.netProfitMarginTTM),
      grossMarginTtm: toNum(r.grossProfitMarginTTM),
      operatingMarginTtm: toNum(r.operatingProfitMarginTTM),
      roiTtm: null,
      marketCap: toNum(q.marketCap),
    }
  }

  async getValuation(symbol: string): Promise<ValuationSnapshot> {
    const [ratios, metrics, quotes, estimates, yahoo] = await Promise.all([
      get<FmpRatiosTtm[]>(symbol, '/ratios-ttm'),
      get<FmpKeyMetricsTtm[]>(symbol, '/key-metrics-ttm'),
      get<FmpQuote[]>(symbol, '/quote'),
      get<FmpAnnualEstimate[]>(symbol, '/analyst-estimates', { period: 'annual', limit: '10' }),
      // FMP's priceToEarningsRatioTTM uses an adjusted-EPS basis that reads low
      // vs the headline GAAP-diluted trailing P/E quoted everywhere else, and it
      // has no 5-yr-expected PEG. Pull both from keyless Yahoo (parallel,
      // best-effort).
      new YahooProvider().getValuation(symbol).catch(() => null),
    ])
    const r = ratios[0] ?? {}
    const km = metrics[0] ?? {}
    const q = quotes[0] ?? {}

    const price = toNum(q.price)
    const trailingPe = posPe(yahoo?.trailingPe ?? toNum(r.priceToEarningsRatioTTM))
    const peg5yr = posPe(yahoo?.peg5yr ?? null)

    // Forward P/E: derive it from price ÷ next fiscal-year consensus EPS. The
    // stable quote no longer carries `pe`/`eps`, so we pull the nearest future
    // annual estimate (smallest period-end date past today). If there's no
    // usable estimate, leave null and step 5 degrades to n/a (calc engine).
    const t = today()
    const nextEstimate = estimates
      .filter((e) => e.date > t && (toNum(e.epsAvg) ?? 0) > 0)
      .sort((a, b) => a.date.localeCompare(b.date))[0]
    const forwardEps = nextEstimate ? toNum(nextEstimate.epsAvg) : null
    const fmpForwardPe =
      price !== null && price > 0 && forwardEps !== null && forwardEps > 0 ? price / forwardEps : null
    // Forward P/E = Yahoo's value (what Yahoo Finance shows); it drives BOTH the
    // Forward P/E column AND the NTM EPS Growth (= trailing ÷ forward × 100).
    // FMP's analyst-estimate derivation is only a fallback when Yahoo lacks it.
    const forwardPe = posPe(yahoo?.forwardPe ?? fmpForwardPe)

    // toNum, not raw e.epsAvg: FMP returns numerics as strings on this exact
    // field in some responses — the same reason forwardEps a few lines above
    // (also read from `estimates`) already wraps it in toNum. Without this,
    // a string epsAvg makes isNum() false in forwardEpsCagr and the fallback
    // silently returns null forever, with nothing anywhere reporting why.
    const epsCagr5yrEst = forwardEpsCagr(
      estimates.map((e) => ({ date: e.date, eps: toNum(e.epsAvg) })),
      t,
    )

    return {
      asOf: t,
      price,
      trailingPe,
      forwardPe,
      peg5yr,
      epsCagr5yrEst,
      netMarginTtm: toNum(r.netProfitMarginTTM),
      grossMarginTtm: toNum(r.grossProfitMarginTTM),
      operatingMarginTtm: toNum(r.operatingProfitMarginTTM),
      roiTtm: toNum(km.returnOnInvestedCapitalTTM),
      marketCap: toNum(q.marketCap),
    }
  }

  /** Real, attributed news for `symbol` from FMP's `/news/stock` endpoint —
   *  title, excerpt, publisher and link exactly as the provider returned
   *  them, never generated or paraphrased (see NewsItem's own doc comment).
   *  This endpoint takes `symbols` (plural) — passed here as an explicit
   *  extra param — alongside the `symbol` (singular) `get()` already sets
   *  unconditionally on every request; both present together is fine, FMP
   *  ignores the one it doesn't use. Never throws: any failure — network,
   *  rate limit, no coverage for this symbol — degrades to `[]`, matching
   *  this method's own contract on DataProvider. */
  async getStockNews(symbol: string, limit: number): Promise<NewsItem[]> {
    try {
      const rows = await get<FmpNewsItem[]>(symbol, '/news/stock', {
        symbols: symbol,
        limit: String(limit),
      })
      // The url check is more than truthiness: escapeHtml at render time
      // fully prevents attribute breakout (it escapes the quote that would
      // close the href="..." attribute), but it does nothing about SCHEME —
      // an href="javascript:..." with no quote or angle bracket in it passes
      // through untouched. Every mail client that matters strips non-http(s)
      // hrefs during sanitization, so this was never exploitable in the
      // actual delivery medium, but requiring http(s) here is free and also
      // discards a relative path (e.g. '/article/1'), which would otherwise
      // render as a dead link resolving against the mail client's own origin.
      //
      // Also requires SOME attribution (publisher or site) — this used to
      // fall back to a literal "Unknown source" byline under a real,
      // verbatim article excerpt, which is worse than showing nothing: an
      // excerpt this feature's whole premise is "attributed" cannot ship
      // unattributed. An item FMP itself can't name a source for is dropped
      // rather than mislabeled.
      return rows
        .filter(
          (r) =>
            r.title &&
            r.publishedDate &&
            /^https?:\/\//i.test(r.url ?? '') &&
            (r.publisher || r.site),
        )
        .map((r) => ({
          title: r.title as string,
          snippet: r.text ?? '',
          publisher: (r.publisher || r.site) as string,
          site: r.site ?? '',
          url: r.url as string,
          publishedAt: r.publishedDate as string,
        }))
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        .slice(0, limit)
    } catch (e) {
      console.error(`[fmp] news fetch failed for ${symbol}: ${(e as Error).message}`)
      return []
    }
  }

  async getAnnualFinancials(symbol: string, years: number): Promise<AnnualRow[]> {
    const rows = await get<FmpIncome[]>(symbol, '/income-statement', {
      period: 'annual',
      limit: String(years),
    })
    return rows
      .map<AnnualRow>((r) => ({
        fiscalYear: Number(r.fiscalYear) || 0,
        revenue: toNum(r.revenue),
        netIncome: toNum(r.netIncome),
      }))
      .filter((r) => r.fiscalYear > 0)
      .sort((a, b) => a.fiscalYear - b.fiscalYear)
  }
}
