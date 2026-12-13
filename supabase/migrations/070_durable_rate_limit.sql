-- Durable, cross-instance rate limiting. The in-memory limiter in
-- src/lib/rate-limit.ts only counts within one serverless instance; this
-- table + function give the sensitive endpoints a shared counter.
-- Server-only: reachable by the service role, never by anon/authenticated.

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  key      TEXT PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_key TEXT,
  p_limit INTEGER,
  p_window_ms INTEGER
)
RETURNS TABLE (allowed BOOLEAN, remaining INTEGER, reset_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
  v_reset TIMESTAMPTZ;
BEGIN
  INSERT INTO public.rate_limit_buckets AS b (key, count, reset_at)
  VALUES (p_key, 1, now() + make_interval(secs => p_window_ms / 1000.0))
  ON CONFLICT (key) DO UPDATE SET
    count = CASE WHEN b.reset_at <= now() THEN 1 ELSE b.count + 1 END,
    reset_at = CASE
      WHEN b.reset_at <= now()
        THEN now() + make_interval(secs => p_window_ms / 1000.0)
      ELSE b.reset_at
    END
  RETURNING b.count, b.reset_at INTO v_count, v_reset;

  -- Opportunistic cleanup so the table stays tiny.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_buckets WHERE reset_at < now() - interval '1 hour';
  END IF;

  RETURN QUERY SELECT v_count <= p_limit, GREATEST(p_limit - v_count, 0), v_reset;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(TEXT, INTEGER, INTEGER) TO service_role;
