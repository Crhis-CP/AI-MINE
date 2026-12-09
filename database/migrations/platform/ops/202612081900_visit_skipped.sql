-- Visit statistics count a page once per client and day (TASK-1001, Owner 2026-12-08: one article showed thousands of
-- views, more than the site's clicks). What the beacon reported but was not a page view is kept per day as two counts,
-- so the admin can show what was left out: the same client's page again that day, and clients that are machines.
ALTER TABLE ops.visit_days
  ADD COLUMN repeat_views integer NOT NULL DEFAULT 0 CHECK (repeat_views >= 0),
  ADD COLUMN machine_views integer NOT NULL DEFAULT 0 CHECK (machine_views >= 0);
