-- Keep the import-to-case-to-archive result visible and repairable per source row.
ALTER TABLE import_row
  ADD COLUMN IF NOT EXISTS archive_projection_status text NOT NULL DEFAULT 'not_attempted',
  ADD COLUMN IF NOT EXISTS archive_id uuid REFERENCES archive_item;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='import_row_archive_projection_status_check'
      AND conrelid='import_row'::regclass
  ) THEN
    ALTER TABLE import_row
      ADD CONSTRAINT import_row_archive_projection_status_check
      CHECK (archive_projection_status IN ('not_attempted','not_applicable','review_pending','not_ready','blocked_pii','no_form'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS import_row_archive_projection_idx
  ON import_row(batch_id, archive_projection_status);
