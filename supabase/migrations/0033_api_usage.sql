-- ─── 0033: per-day provider call budget ─────────────────────────────
-- FMP's free plan allows 250 requests a day across the whole account, and a
-- single refresh once spent 406. Every FMP request now takes one unit from
-- today's row here first (see src/market-data/providers/fmp.ts), and is never
-- sent once the day's budget is gone. The counter lives in the database, not
-- in process memory, because the budget is account-wide: it has to hold
-- across the ingest cron, the digest cron, manual re-runs and every
-- serverless instance at once. Idempotent, no RLS, conventions follow 0026.

CREATE TABLE IF NOT EXISTS public.screener_api_usage (
  day       date NOT NULL,
  provider  text NOT NULL,
  calls     integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);

-- Atomically takes one call from (p_provider, p_day) if fewer than p_limit
-- have been taken. Returns true when the caller may make the request. A single
-- statement, so two concurrent callers can never both take the last unit.
CREATE OR REPLACE FUNCTION public.take_api_call(p_provider text, p_day date, p_limit integer)
RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
  ok boolean;
BEGIN
  INSERT INTO public.screener_api_usage AS u (day, provider, calls)
  VALUES (p_day, p_provider, 1)
  ON CONFLICT (day, provider) DO UPDATE
    SET calls = u.calls + 1
    WHERE u.calls < p_limit
  RETURNING true INTO ok;
  RETURN coalesce(ok, false);
END;
$$;
