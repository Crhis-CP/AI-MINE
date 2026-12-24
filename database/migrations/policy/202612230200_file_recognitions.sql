-- What a document recognition gave for an archived file (TASK-1062): the words of a scan, a Word file or a picture, as
-- the provider returned them, kept by the file's own hash so that the same bytes are never paid for twice, whichever
-- document they belong to. Rows are only added: one for each request that was answered. `refused` is final; `failed` may
-- pass, and is final after a few tries (modules/policy/backend/pipeline/reading/recognition.ts).
CREATE TABLE policy.file_recognitions (
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
  mode text NOT NULL CHECK (mode IN ('text_recognition', 'rich_layout_recognition')),
  attempt_id text NOT NULL CHECK (attempt_id <> ''),
  receipt_id bigint NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('read', 'refused', 'failed')),
  reason text CHECK (reason IN ('protected', 'unreadable', 'too_many_pages', 'too_large', 'timeout', 'not_accepted', 'unavailable')),
  page_count integer NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  pages jsonb CHECK (jsonb_typeof(pages) = 'array'),
  input_tokens integer CHECK (input_tokens >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_sha256, mode, attempt_id),
  CHECK ((outcome = 'read') = (pages IS NOT NULL)),
  CHECK ((outcome = 'read') = (reason IS NULL))
);
CREATE INDEX policy_file_recognitions_created ON policy.file_recognitions(created_at);
