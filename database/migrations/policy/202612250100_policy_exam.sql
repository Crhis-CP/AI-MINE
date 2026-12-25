-- The exam that gives a full interpretation its place on the site and takes it back (TASK-1061): the papers the Owner
-- approved, every sitting of them, and the releases a passed sitting gives. The Owner's own releases stay where they are,
-- in policy.quality_releases; nothing here writes them.

-- One paper as it was approved: the text of its files, whose approval it has, on which card, and in which words. Only the
-- setup role writes papers (scripts/policy-exam.ts), and only a person holds one or lets it go again.
CREATE TABLE policy.exam_papers (
  fingerprint text PRIMARY KEY CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  batch text NOT NULL CHECK (batch <> ''),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  approved_by text NOT NULL CHECK (approved_by = 'owner'),
  approved_at timestamptz NOT NULL,
  approval_card text NOT NULL CHECK (approval_card <> ''),
  approval_words text NOT NULL CHECK (approval_words <> ''),
  -- The approved paper this one only adds questions to or draws a tighter line for: its approval covers both.
  extends text REFERENCES policy.exam_papers(fingerprint),
  loaded_at timestamptz NOT NULL DEFAULT now(),
  replaced_at timestamptz,
  -- Sittings begun before this count for nothing: a person wants the paper sat anew.
  counts_from timestamptz NOT NULL DEFAULT now(),
  held_at timestamptz,
  held_by text,
  held_reason text,
  CHECK ((held_at IS NULL) = (held_by IS NULL) AND (held_at IS NULL) = (held_reason IS NULL))
);
CREATE UNIQUE INDEX policy_exam_papers_current ON policy.exam_papers(country) WHERE replaced_at IS NULL;

-- The official originals of the papers, byte for byte; the database checks that they are what their name says.
CREATE TABLE policy.exam_files (
  sha256 text PRIMARY KEY,
  body bytea NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sha256 = encode(pg_catalog.sha256(body), 'hex'))
);

-- A sitting: the whole paper, or a few of its documents every week. `program` and `routes` say which program and which
-- models it examines; the figures are those of its worst round. What it asked and was answered stays with the receipts
-- (subject `policy-exam:<id>`), so a sitting that was cut off is gone through again and pays for no answer twice.
CREATE TABLE policy.exam_sittings (
  id text PRIMARY KEY CHECK (id LIKE 'pqs\_%'),
  fingerprint text NOT NULL REFERENCES policy.exam_papers(fingerprint),
  kind text NOT NULL CHECK (kind IN ('full', 'spot')),
  documents text[] NOT NULL CHECK (pg_catalog.cardinality(documents) > 0),
  program text NOT NULL CHECK (program ~ '^[a-f0-9]{64}$'),
  routes text NOT NULL CHECK (routes ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'passed', 'failed', 'void', 'dropped')),
  -- What keeps it waiting while it runs; why it ended as it did.
  note text,
  rounds_passed integer NOT NULL DEFAULT 0,
  critical_wrong integer,
  other_wrong integer,
  told numeric(6, 5),
  -- Questions asked of false pages, and those among them that the invigilator did not catch.
  false_asked integer,
  false_missed integer,
  models text[] NOT NULL DEFAULT '{}',
  result jsonb,
  lease text,
  lease_until timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  worked_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (id, status),
  UNIQUE (id, status, kind),
  CHECK ((status = 'running') = (finished_at IS NULL)),
  -- No sitting passes below the line the Owner approved on 2026-12-22, whatever the program says; a paper may ask for more.
  CHECK (status <> 'passed' OR (
    result IS NOT NULL AND pg_catalog.cardinality(models) > 0
    AND rounds_passed >= CASE kind WHEN 'full' THEN 2 ELSE 1 END
    AND critical_wrong IS NOT DISTINCT FROM 0 AND coalesce(other_wrong <= 1, false) AND coalesce(told >= 0.8, false)
    AND coalesce(false_asked > 0, false) AND false_missed IS NOT DISTINCT FROM 0))
);
CREATE UNIQUE INDEX policy_exam_sittings_running ON policy.exam_sittings(fingerprint) WHERE status = 'running';
CREATE INDEX policy_exam_sittings_paper ON policy.exam_sittings(fingerprint, started_at DESC);

-- What a passed sitting of a whole paper gives: 30 days for the sources, languages, program and models it was sat with.
-- A passed spot check gives another 30 days. Only a sitting that passed can be named here, and each gives one release.
-- `models` names each with the part it had (`policy-verify=pmodel1:…`); `showing` is the part of the program that stored
-- pages are drawn by at every look.
CREATE TABLE policy.exam_releases (
  id text PRIMARY KEY CHECK (id LIKE 'pqx\_%'),
  sitting_id text NOT NULL UNIQUE,
  checked_by text NOT NULL,
  passed text NOT NULL DEFAULT 'passed' CHECK (passed = 'passed'),
  sat text NOT NULL DEFAULT 'full' CHECK (sat = 'full'),
  fingerprint text NOT NULL REFERENCES policy.exam_papers(fingerprint),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  program text NOT NULL CHECK (program ~ '^[a-f0-9]{64}$'),
  showing text NOT NULL CHECK (showing ~ '^[a-f0-9]{64}$'),
  routes text NOT NULL CHECK (routes ~ '^[a-f0-9]{64}$'),
  source_ids text[] NOT NULL CHECK (pg_catalog.cardinality(source_ids) > 0),
  languages text[] NOT NULL CHECK (pg_catalog.cardinality(languages) > 0),
  fulltext_recipe text NOT NULL CHECK (fulltext_recipe <> ''),
  interpretation_recipe text NOT NULL CHECK (interpretation_recipe <> ''),
  models text[] NOT NULL CHECK (pg_catalog.cardinality(models) > 0),
  issued_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text,
  FOREIGN KEY (sitting_id, passed, sat) REFERENCES policy.exam_sittings(id, status, kind),
  FOREIGN KEY (checked_by, passed) REFERENCES policy.exam_sittings(id, status),
  -- Thirty days, in hours: a day is not equally long in every time zone.
  CHECK (valid_until <= checked_at + interval '720 hours'),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX policy_exam_releases_country ON policy.exam_releases(country, issued_at DESC);

-- The worker writes releases, so the table itself holds it to them: what was given stays as it was given, what was
-- withdrawn stays withdrawn, and days are added by nothing but another sitting of the same paper, program and models.
CREATE FUNCTION policy.guard_exam_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, policy AS $$
DECLARE
  sitting text;
  paper text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'a withdrawn exam release stays withdrawn';
    END IF;
    IF pg_catalog.to_jsonb(NEW) - 'checked_by' - 'checked_at' - 'valid_until' - 'revoked_at' - 'revoked_reason'
      IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - 'checked_by' - 'checked_at' - 'valid_until' - 'revoked_at' - 'revoked_reason' THEN
      RAISE EXCEPTION 'an exam release stays as it was given';
    END IF;
    IF NEW.checked_by = OLD.checked_by AND (NEW.checked_at <> OLD.checked_at OR NEW.valid_until > OLD.valid_until) THEN
      RAISE EXCEPTION 'only another sitting prolongs an exam release';
    END IF;
  ELSE
    IF NEW.checked_by <> NEW.sitting_id THEN
      RAISE EXCEPTION 'an exam release is given by one sitting';
    END IF;
    SELECT fingerprint INTO paper FROM policy.exam_papers WHERE fingerprint = NEW.fingerprint AND country = NEW.country;
    IF paper IS NULL THEN
      RAISE EXCEPTION 'an exam release is for the country of its paper';
    END IF;
  END IF;
  -- It names the models of the sitting that gives it, no fewer and no more; a check of a few originals may have needed fewer.
  SELECT id INTO sitting FROM policy.exam_sittings WHERE id = NEW.checked_by AND fingerprint = NEW.fingerprint
    AND program = NEW.program AND routes = NEW.routes AND models <@ NEW.models AND (TG_OP = 'UPDATE' OR NEW.models <@ models)
    AND finished_at >= NEW.checked_at;
  IF sitting IS NULL THEN
    RAISE EXCEPTION 'no such sitting of this paper, program and models';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER policy_exam_release_guard BEFORE INSERT OR UPDATE ON policy.exam_releases
  FOR EACH ROW EXECUTE FUNCTION policy.guard_exam_release();

-- When the Owner took back a release of their own: a country that has no paper yet starts with its exam held where that
-- came after the approval of the paper. It is not known of what was taken back before there was an exam.
ALTER TABLE policy.quality_releases ADD COLUMN revoked_at timestamptz;

-- When the source last answered for a document, also that it has it no more. A document that is made again from its
-- archive, as it is after every exam another program has passed, is asked for when it would have been.
ALTER TABLE policy.material_workflows ADD COLUMN looked_at timestamptz;
UPDATE policy.material_workflows AS work SET looked_at=seen.last
  FROM (SELECT source_id,material_id,max(observed_at) AS last FROM policy.metadata_observations GROUP BY source_id,material_id) AS seen
  WHERE seen.source_id=work.source_id AND seen.material_id=work.material_id;
