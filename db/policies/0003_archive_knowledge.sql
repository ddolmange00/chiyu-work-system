ALTER TABLE archive_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE archive_item FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS archive_read ON archive_item;
CREATE POLICY archive_read ON archive_item FOR SELECT USING (
  source_layer='public' OR office_id=current_setting('app.office_id')::uuid
);

DROP POLICY IF EXISTS archive_office_insert ON archive_item;
CREATE POLICY archive_office_insert ON archive_item FOR INSERT WITH CHECK (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND current_setting('app.role') IN ('owner','reviewer')
);

DROP POLICY IF EXISTS archive_office_update ON archive_item;
CREATE POLICY archive_office_update ON archive_item FOR UPDATE USING (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND current_setting('app.role') IN ('owner','reviewer')
) WITH CHECK (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND current_setting('app.role') IN ('owner','reviewer')
);

DROP POLICY IF EXISTS archive_public_enrichment ON archive_item;
CREATE POLICY archive_public_enrichment ON archive_item FOR UPDATE USING (
  source_layer='public' AND current_setting('app.role')='owner'
) WITH CHECK (source_layer='public');

GRANT SELECT,INSERT,UPDATE ON archive_item TO chiyu_app;
REVOKE DELETE,TRUNCATE ON archive_item FROM chiyu_app;
