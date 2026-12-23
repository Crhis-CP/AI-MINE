-- Story convergence in shadow (TASK-1041 step 2): each pair of live stories the story key tied (two events that may be
-- one) and was put to the story judge as a trial, with what the judge answered. One row per pair and key ruleset:
-- an answered pair is not asked again; a pair that got no answer keeps how often it was tried, and is tried again
-- later. Nothing reads these rows to change a story; they exist to measure the judge on real pairs before any switch.
CREATE TABLE events.story_questions (
  lane text NOT NULL DEFAULT 'news' CHECK (lane='news'),
  -- The two stories, the lower id first: the same two stories are one row whichever of them the key met first.
  story_a bigint NOT NULL,
  story_b bigint NOT NULL,
  ruleset text NOT NULL,
  -- Why the pair was asked: [{ kind, key, a, b }], kind one of twin, name, document, amount, wording; a and b are
  -- the cards (article ids) of story_a and story_b that share the key.
  ties jsonb NOT NULL CHECK (jsonb_typeof(ties)='array'),
  -- A twin (one report carried by two sources) is among the ties: the only kind that is certain on its own.
  certain boolean NOT NULL,
  -- How often the pair was put to the judge, and when last. For an answered pair that is when it was answered.
  tries smallint NOT NULL DEFAULT 1 CHECK (tries>0),
  tried_at timestamptz NOT NULL,
  -- Why the last try brought no answer: 'unjudged' (the judge takes no such pair) or the error. Null once answered.
  problem text,
  -- The answer. would_merge: both readings saw one story, the two would have merged, into_story surviving.
  -- report_a and report_b are the first reports (article ids) of the two stories, the texts the models compared.
  -- first_relation is the grouping model's reading; second_relation the review model's (null: not needed or not reached).
  would_merge boolean,
  into_story bigint,
  report_a text,
  report_b text,
  first_relation text,
  second_relation text,
  difference text,
  PRIMARY KEY (story_a, story_b, ruleset),
  CONSTRAINT story_questions_order CHECK (story_a<story_b),
  -- A row without an answer carries only the problem; an answered row carries the answer and no problem.
  CONSTRAINT story_questions_answer CHECK (CASE WHEN would_merge IS NULL
    THEN problem IS NOT NULL AND into_story IS NULL AND report_a IS NULL AND report_b IS NULL
      AND first_relation IS NULL AND second_relation IS NULL AND difference IS NULL
    ELSE problem IS NULL AND into_story IS NOT NULL AND into_story IN (story_a, story_b)
      AND report_a IS NOT NULL AND report_b IS NOT NULL AND first_relation IS NOT NULL END)
);
CREATE INDEX story_questions_tried_idx ON events.story_questions(tried_at);
