-- F-003: registro completo de cada partida da sala (espelho de state_json.historico).
ALTER TABLE public.matches
  ADD COLUMN IF NOT EXISTS duration_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS draw_mode TEXT,
  ADD COLUMN IF NOT EXISTS with_rounds BOOLEAN,
  ADD COLUMN IF NOT EXISTS team_size SMALLINT,
  ADD COLUMN IF NOT EXISTS cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS corrected BOOLEAN NOT NULL DEFAULT FALSE;
