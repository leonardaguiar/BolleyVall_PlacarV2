-- F-036: uma linha por execução bem-sucedida da rotina que mantém o banco ativo.
-- A própria rotina apaga as linhas com mais de 90 dias.
CREATE TABLE IF NOT EXISTS public.keep_alive_runs (
  executed_at TIMESTAMPTZ PRIMARY KEY DEFAULT NOW()
);

ALTER TABLE public.keep_alive_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.keep_alive_runs
  FROM PUBLIC, anon, authenticated;
