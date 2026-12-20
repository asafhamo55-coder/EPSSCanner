import type { AnnualRow, DataProvider, EpsRow, NewsItem, ValuationSnapshot } from '../provider'
import { FmpProvider } from './fmp'
import { YahooProvider } from './yahoo'

// Yahoo for everything that moves daily, FMP only for what Yahoo cannot give.
//
// FMP's free plan allows 250 requests a day; the all-FMP refresh spent 406.
// Valuation (price, market cap, P/E, margins) and the company profile are what
// the refresh needs for every ticker every day, and Yahoo serves them keyless.
//
// EPS history stays on FMP because Yahoo returns only the last four reported
// quarters, and the YoY gate compares a quarter with the same quarter a year
// earlier — it needs five. On Yahoo alone every ticker would fail that gate and
// the digest would have no picks. The two also label quarters differently
// (FMP by report date, Yahoo by period end), so the series cannot be mixed.
// Annuals stay on FMP with it for the five years Yahoo also cuts short.
//
// ingestTicker only fetches EPS and annuals on its full path, so this costs two
// FMP requests per ticker near the market-cap gate and none for the rest, plus
// the picks' news. Rows are labelled 'fmp': the source column exists to keep a
// ticker's EPS and annual keys single-source, and those still come from FMP.
export class HybridProvider implements DataProvider {
  private fmp = new FmpProvider()
  private yahoo = new YahooProvider()

  getProfile(symbol: string): Promise<{ name: string | null; currency: string | null }> {
    return this.yahoo.getProfile(symbol)
  }

  getQuarterlyEps(symbol: string, quarters: number): Promise<EpsRow[]> {
    return this.fmp.getQuarterlyEps(symbol, quarters)
  }

  getValuation(symbol: string): Promise<ValuationSnapshot> {
    return this.yahoo.getValuation(symbol)
  }

  getValuationLight(symbol: string): Promise<ValuationSnapshot> {
    return this.yahoo.getValuationLight(symbol)
  }

  getAnnualFinancials(symbol: string, years: number): Promise<AnnualRow[]> {
    return this.fmp.getAnnualFinancials(symbol, years)
  }

  getStockNews(symbol: string, limit: number): Promise<NewsItem[]> {
    return this.fmp.getStockNews(symbol, limit)
  }
}
