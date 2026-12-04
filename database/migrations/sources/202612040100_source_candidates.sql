-- Candidate news sources for the automatic source pipeline (TASK-0770, docs/04-architecture/source-pipeline.md).
-- One row per candidate entry URL. Candidates are imported per country with scripts/source-candidates.ts (the files stay
-- out of the repository, DEC-79); the worker probes each one (robots, feed discovery, preview), runs the ones that pass as isolated trial sources
-- (collected, never judged by a model, never public), and promotes trials that kept delivering relevant, dated
-- items to editorial. A source a person edits afterwards is released from the pipeline and never touched again.
--   state: pending (due to be probed) | trial (source created, isolated) | promoted (editorial) |
--          parked (probe did not pass; retried at next_probe_at) | rejected (trial did not pass) |
--          released (a person took the source over) | retired (taken off the candidate list before it ran)
--   reason: the code of the last outcome (robots_disallowed, no_config, stale, off_topic, duplicate, ...).
--   hint: the imported entry's optional fields (feed, kind/config, tier, first_party, owner_entity_id, ref); hint_hash
--   changes when a re-import changes the entry, which makes a parked or rejected candidate due again.
--   source_fingerprint: a hash of the person-controlled settings of the source as the pipeline last left them; any
--   difference means a person took the source over; source_seen_at is that committed version's time.
--   pending_fingerprint / pending_at: the fingerprint a pipeline write about to commit will leave, saved before it, so
--   a stop between the source commit and saving the candidate is recognised as the pipeline's own change.
--   promoted_at / promoted_per_day: when the pipeline promoted it (the daily count keeps it whatever happens later) and
--   the new items a day it brings in (the promotion budget).
CREATE TABLE sources.source_candidates (
  id text PRIMARY KEY,
  url text NOT NULL,
  country text NOT NULL,
  region text NOT NULL,
  publisher text NOT NULL CHECK (publisher IN ('government','company','association','media','data')),
  language text,
  name text NOT NULL,
  origin text NOT NULL DEFAULT 'import',
  hint jsonb NOT NULL DEFAULT '{}'::jsonb,
  hint_hash text NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','trial','promoted','parked','rejected','released','retired')),
  reason text,
  source_id text REFERENCES public.sources(id),
  source_fingerprint text,
  source_seen_at timestamptz,
  pending_fingerprint text,
  pending_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_probe_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_probe jsonb,
  trial_started_at timestamptz,
  decided_at timestamptz,
  promoted_at timestamptz,
  promoted_per_day double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX source_candidates_due ON sources.source_candidates(next_probe_at) WHERE state IN ('pending','parked');
CREATE INDEX source_candidates_running ON sources.source_candidates(state, trial_started_at) WHERE state IN ('trial','promoted');
CREATE INDEX source_candidates_country ON sources.source_candidates(country, state);
CREATE UNIQUE INDEX source_candidates_source ON sources.source_candidates(source_id) WHERE source_id IS NOT NULL;
