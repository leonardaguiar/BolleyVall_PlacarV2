-- F-005: link curto próprio para os acessos da sala e contador de tentativas inválidas.
-- O banco guarda só o hash do código (busca e unicidade) e o token longo cifrado com o código.

ALTER TABLE public.session_access
  ADD COLUMN IF NOT EXISTS short_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS short_token_box TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_session_access_short_code_hash
  ON public.session_access (short_code_hash);

CREATE TABLE IF NOT EXISTS public.short_link_attempts (
  client_key TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  failure_count INTEGER NOT NULL CHECK (failure_count >= 0),
  blocked_until TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_short_link_attempts_window
  ON public.short_link_attempts (window_started_at);

ALTER TABLE public.short_link_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.short_link_attempts
  FROM PUBLIC, anon, authenticated;
