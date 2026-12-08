-- 法规初筛 (TASK-0921): one model answer per archived revision and triage recipe. Whether the document is a final
-- legal instrument that concerns mining, its importance and Chinese title; the quotes were checked against the request.
-- A new recipe adds rows beside the old ones and never rewrites them.
CREATE TABLE policy.triage_results (
  revision_id text NOT NULL REFERENCES policy.document_revisions(id),
  recipe text NOT NULL CHECK (recipe <> ''),
  expression_id text NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('mining_instrument', 'not_mining', 'not_instrument', 'uncertain')),
  importance smallint CHECK (importance BETWEEN 1 AND 5),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  receipt_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (revision_id, recipe),
  CHECK ((verdict = 'mining_instrument') = (importance IS NOT NULL))
);
CREATE INDEX policy_triage_expression ON policy.triage_results(expression_id, created_at DESC);
