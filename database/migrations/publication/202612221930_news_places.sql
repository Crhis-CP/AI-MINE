-- The role each place plays in a news item (TASK-1042): where it happened, where a rule applies, who is affected,
-- head office, issuer, background. The structure step already returns them with quotes checked against the original;
-- only the active codes were projected (jurisdictions). No quote is stored here: quotes are source text.
-- places: [{"code":"AR","roles":["event_location"]}], NULL when not known.
-- places_at: the updated_at of the projection these roles were read for. The row is current only while the two are
-- equal, so a release that knows nothing of these columns (a rollback) makes the roles it leaves behind stale by
-- itself. Existing rows start stale; the publication.news-places repair reads them from the stored analysis.
ALTER TABLE publication.news_geography
  ADD COLUMN places jsonb,
  ADD COLUMN places_at timestamptz,
  ADD CONSTRAINT news_geography_places CHECK (places IS NULL OR (jsonb_typeof(places) = 'array' AND places_at IS NOT NULL));
CREATE INDEX news_geography_places_stale ON publication.news_geography(article_id) WHERE places_at IS DISTINCT FROM updated_at;
