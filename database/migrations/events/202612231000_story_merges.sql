-- The record of story merges (TASK-1041 step 3): what each merge moved, so a wrong one can be undone. Until now a
-- merge left its two story ids in the audit log and nothing else: which facts and reports had been whose was lost the
-- moment the merge committed. One row per merge, written in the merge's own transaction; an undo puts back what the
-- row names and then marks the row. An undone row stays: it says a person took these two stories apart, and the
-- system does not merge them again by itself (pipeline/events/story-merges.ts keptApart).
CREATE TABLE events.story_merges (
  id bigserial PRIMARY KEY,
  lane text NOT NULL DEFAULT 'news' CHECK (lane='news'),
  -- The story that was merged away and the one it went into (public.stories ids).
  from_story bigint NOT NULL,
  into_story bigint NOT NULL,
  -- Who merged ("grouping" for the system's own merges, otherwise the administrator) and the reason given.
  actor text NOT NULL,
  reason text NOT NULL,
  merged_at timestamptz NOT NULL DEFAULT now(),
  -- The facts the merge moved (public.facts ids), every fact of from_story at that moment, and the facts into_story
  -- held itself.
  facts bigint[] NOT NULL,
  into_facts bigint[] NOT NULL,
  -- The reports of both stories at that moment (public.fact_articles, roles primary and report):
  -- [{ side, fact, article, role }], side "from" or "into". The grouping engine may move a single report from a fact
  -- of one side into a fact of the other while the two are one story; the undo reads here whose it was.
  members jsonb NOT NULL CHECK (jsonb_typeof(members)='array'),
  -- from_story's heat evidence as it was (public.story_signals): [{ article_id, participant_key, source_id, kind,
  -- observed_at, kept }]. kept: the row went to into_story; false when into_story already held one for that report.
  signals jsonb NOT NULL CHECK (jsonb_typeof(signals)='array'),
  -- Both stories' first and latest report times before the merge widened into_story's.
  from_first_report_at timestamptz,
  from_latest_at timestamptz,
  into_first_report_at timestamptz,
  into_latest_at timestamptz,
  -- The undo: when, by whom, why, and what it did ({ facts, left, later, signals, moved, astray }; see
  -- pipeline/events/story-merges.ts StoryMergeUndone).
  undone_at timestamptz,
  undone_by text,
  undo_reason text,
  undo_result jsonb,
  CONSTRAINT story_merges_two_stories CHECK (from_story<>into_story),
  CONSTRAINT story_merges_undo CHECK (CASE WHEN undone_at IS NULL
    THEN undone_by IS NULL AND undo_reason IS NULL AND undo_result IS NULL
    ELSE undone_by IS NOT NULL AND undo_reason IS NOT NULL AND undo_result IS NOT NULL END)
);
CREATE INDEX story_merges_into_idx ON events.story_merges(into_story);
CREATE INDEX story_merges_from_idx ON events.story_merges(from_story);
-- The pairs a person took apart, read before every automatic merge.
CREATE INDEX story_merges_undone_idx ON events.story_merges(id) WHERE undone_at IS NOT NULL;
