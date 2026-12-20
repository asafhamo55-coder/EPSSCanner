import type { DataProvider } from './provider'
import { FmpProvider } from './providers/fmp'
import { HybridProvider } from './providers/hybrid'
import { MockProvider } from './providers/mock'
import { YahooProvider } from './providers/yahoo'

export type {
  DataProvider,
  EpsRow,
  ValuationSnapshot,
  AnnualRow,
} from './provider'
export { ProviderError } from './provider'
export { FmpProvider } from './providers/fmp'
export { HybridProvider } from './providers/hybrid'
export { MockProvider } from './providers/mock'
export { YahooProvider } from './providers/yahoo'

/**
 * Resolve the active provider from MARKET_DATA_PROVIDER ('yahoo' | 'fmp' |
 * 'hybrid' | 'mock').
 *
 * Mock is opt-IN only — synthetic data ONLY when MARKET_DATA_PROVIDER==='mock'.
 * With no explicit choice we use live FMP when an API key is configured, else
 * keyless Yahoo. We NEVER silently fall back to mock: that would fabricate
 * "(mock)" numbers in production. The keyless Yahoo fallback also means a
 * dropped/empty FMP key degrades to real Yahoo data instead of breaking ingest.
 *
 * With a key, the default is the hybrid, not all-FMP: a full FMP refresh of the
 * watchlist costs more requests than the free plan allows in a day. See
 * providers/hybrid.ts. 'fmp' remains available explicitly for a paid plan.
 */
export function getProvider(): DataProvider {
  const choice = process.env.MARKET_DATA_PROVIDER?.toLowerCase()
  if (choice === 'mock') return new MockProvider()
  if (choice === 'yahoo') return new YahooProvider()
  if (choice === 'fmp') return new FmpProvider()
  if (choice === 'hybrid') return new HybridProvider()
  return process.env.MARKET_DATA_FMP_API_KEY ? new HybridProvider() : new YahooProvider()
}
