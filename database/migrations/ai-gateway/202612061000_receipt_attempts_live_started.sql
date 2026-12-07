-- providers/usage-protection.ts (main 1b3d5161: lines 297, 450, 467): index live attempt time scans instead of the full history.
-- Large databases: prebuild this index CONCURRENTLY and confirm it is valid before the release transaction.
CREATE INDEX IF NOT EXISTS receipt_attempts_live_started_idx ON public.receipt_attempts (started_at) WHERE origin = 'live';
