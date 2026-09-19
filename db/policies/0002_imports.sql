ALTER TABLE import_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batch FORCE ROW LEVEL SECURITY;
ALTER TABLE import_row ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_row FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_batch_office ON import_batch;
CREATE POLICY import_batch_office ON import_batch USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
DROP POLICY IF EXISTS import_row_office ON import_row;
CREATE POLICY import_row_office ON import_row USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
GRANT SELECT,INSERT,UPDATE ON import_batch,import_row TO chiyu_app;

