-- The reader pages ask one table whether a full interpretation may be shown. A release of the policy exam (TASK-1061)
-- opens its window here like one of the Owner's, and says so. The worker sits the exam, so it writes these windows; the
-- Owner's stay with the setup role that owns the table.
ALTER TABLE publication.policy_quality_windows
  ADD COLUMN issued_by text NOT NULL DEFAULT 'owner' CHECK (issued_by IN ('owner', 'exam')),
  ADD CONSTRAINT policy_quality_windows_issuer CHECK ((issued_by = 'exam') = (id LIKE 'pqx\_%'));

CREATE FUNCTION publication.guard_quality_window() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, publication AS $$
DECLARE
  signer text;
  standing text;
BEGIN
  IF NEW.issued_by = 'owner' OR (TG_OP = 'UPDATE' AND OLD.issued_by = 'owner') THEN
    SELECT tableowner INTO signer FROM pg_catalog.pg_tables
      WHERE schemaname = 'publication' AND tablename = 'policy_quality_windows' AND tableowner = current_user;
    IF signer IS NULL THEN
      SELECT rolname INTO signer FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolsuper;
    END IF;
    IF signer IS NULL THEN
      RAISE EXCEPTION 'only the setup role signs for the Owner';
    END IF;
  END IF;
  -- An exam window is open only as long as the release behind it, and that one names a sitting that passed.
  IF NEW.issued_by = 'exam' AND NOT NEW.revoked THEN
    SELECT id INTO standing FROM policy.exam_releases WHERE id = NEW.id AND revoked_at IS NULL AND valid_until >= NEW.valid_until;
    IF standing IS NULL THEN
      RAISE EXCEPTION 'no standing exam release behind this window';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER policy_quality_window_guard BEFORE INSERT OR UPDATE ON publication.policy_quality_windows
  FOR EACH ROW EXECUTE FUNCTION publication.guard_quality_window();
