-- TASK-1046 step 2: how the entities of the library belong together, each fact with the public page that says it.
-- New table only; nothing that exists is changed. Rows are never deleted: a wrong one is revoked with who and why, and
-- a fact that stopped being true gets the day it ended. Listings are not repeated here: entities.statements already
-- holds each company's EXCHANGE:SYMBOL.
CREATE TABLE entities.relations (
  id bigserial PRIMARY KEY,
  entity_id text NOT NULL REFERENCES entities.entities (id),
  -- owned_by: a company that holds a share of an asset (or all of it); operated_by: the company that runs it;
  -- part_of: the larger asset it is a part of; parent: the company that controls a company; located_in: ISO 3166-1 or
  -- 3166-2 code; mineral: a tag of the mineral vocabulary.
  kind text NOT NULL CHECK (kind IN ('owned_by', 'operated_by', 'part_of', 'parent', 'located_in', 'mineral')),
  target_id text REFERENCES entities.entities (id),
  value text,
  -- Percent held, when the source gives it.
  share numeric(5, 2) CHECK (share > 0 AND share <= 100),
  source_url text NOT NULL CHECK (source_url ~ '^https?://[^\s]+$' AND length(source_url) <= 2000),
  checked_on date NOT NULL,
  effective_on date,
  -- The first day the fact no longer held.
  expires_on date,
  origin text NOT NULL CHECK (origin IN ('seed', 'admin')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_at timestamptz,
  revoked_by text,
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL,
  CHECK (target_id IS NULL OR target_id <> entity_id),
  -- A relation points at an entity or carries a code, by its kind, never both. Written without a bare comparison to a
  -- NULL value, which a CHECK would let pass.
  CHECK (
    CASE
      WHEN kind IN ('owned_by', 'operated_by', 'part_of', 'parent') THEN target_id IS NOT NULL AND value IS NULL
      WHEN kind = 'located_in' THEN target_id IS NULL AND value IS NOT NULL AND value ~ '^[A-Z]{2}(-[A-Z0-9]{1,3})?$'
      ELSE target_id IS NULL AND value IS NOT NULL AND value ~ '^[a-z][a-z0-9_-]{0,62}$'
    END
  ),
  CHECK (share IS NULL OR kind = 'owned_by'),
  CHECK (effective_on IS NULL OR expires_on IS NULL OR expires_on > effective_on),
  CHECK (
    CASE status
      WHEN 'revoked' THEN revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND length(trim(coalesce(revoked_reason, ''))) > 0
      ELSE revoked_at IS NULL AND revoked_by IS NULL AND revoked_reason IS NULL
    END
  )
);
-- One row without an end per fact; ended and revoked ones stay beside it. Leads with entity_id, so it also serves reads by entity.
CREATE UNIQUE INDEX relations_open_idx ON entities.relations (entity_id, kind, (coalesce(target_id, value)))
  WHERE status = 'active' AND expires_on IS NULL;
