ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS decision_order text,
  ADD COLUMN IF NOT EXISTS decision_reason text,
  ADD COLUMN IF NOT EXISTS legal_citations text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS content_status text NOT NULL DEFAULT 'metadata_only';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='archive_content_status_check') THEN
    ALTER TABLE archive_item ADD CONSTRAINT archive_content_status_check
      CHECK (content_status IN ('metadata_only','source_extracted','review_pending','human_reviewed'));
  END IF;
END $$;

UPDATE archive_item
SET content_status=CASE
  WHEN reviewed THEN 'human_reviewed'
  WHEN decision_reason IS NOT NULL THEN 'source_extracted'
  ELSE 'metadata_only'
END
WHERE content_status='metadata_only';

CREATE INDEX IF NOT EXISTS archive_decision_reason_search_idx
  ON archive_item USING gin(to_tsvector('simple'::regconfig,coalesce(decision_reason,'')));
CREATE INDEX IF NOT EXISTS archive_legal_citations_idx ON archive_item USING gin(legal_citations);
CREATE INDEX IF NOT EXISTS archive_content_status_idx ON archive_item(source_layer,content_status);
