DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inquiry','customer','case_record','case_event','idempotency_record','marketing_keyword','form_schema','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS inquiry_office ON inquiry;
CREATE POLICY inquiry_office ON inquiry USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
DROP POLICY IF EXISTS customer_access ON customer;
CREATE POLICY customer_access ON customer USING (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR EXISTS (SELECT 1 FROM case_record c WHERE c.customer_id=customer.customer_id AND c.assigned_actor_id=current_setting('app.actor_id')::uuid)))
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
DROP POLICY IF EXISTS case_access ON case_record;
CREATE POLICY case_access ON case_record USING (
  office_id=current_setting('app.office_id')::uuid AND (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid))
  WITH CHECK (office_id=current_setting('app.office_id')::uuid AND (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid));
DROP POLICY IF EXISTS event_access ON case_event;
CREATE POLICY event_access ON case_event USING (
  office_id=current_setting('app.office_id')::uuid AND (current_setting('app.role')='owner' OR EXISTS (SELECT 1 FROM case_record c WHERE c.case_id=case_event.case_id AND c.assigned_actor_id=current_setting('app.actor_id')::uuid)))
  WITH CHECK (office_id=current_setting('app.office_id')::uuid AND actor_id=current_setting('app.actor_id')::uuid AND device_id=current_setting('app.device_id')::uuid);
DROP POLICY IF EXISTS idempotency_own ON idempotency_record;
CREATE POLICY idempotency_own ON idempotency_record USING (actor_id=current_setting('app.actor_id')::uuid)
  WITH CHECK (actor_id=current_setting('app.actor_id')::uuid);
DROP POLICY IF EXISTS marketing_office ON marketing_keyword;
CREATE POLICY marketing_office ON marketing_keyword USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
DROP POLICY IF EXISTS forms_office ON form_schema;
CREATE POLICY forms_office ON form_schema USING (office_id=current_setting('app.office_id')::uuid)
  WITH CHECK (office_id=current_setting('app.office_id')::uuid);
DROP POLICY IF EXISTS audit_insert ON audit_log;
CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (office_id=current_setting('app.office_id')::uuid AND actor_id=current_setting('app.actor_id')::uuid AND device_id=current_setting('app.device_id')::uuid);
DROP POLICY IF EXISTS audit_owner_read ON audit_log;
CREATE POLICY audit_owner_read ON audit_log FOR SELECT USING (office_id=current_setting('app.office_id')::uuid AND current_setting('app.role')='owner');

GRANT USAGE ON SCHEMA public TO chiyu_app;
GRANT SELECT, INSERT, UPDATE ON inquiry, customer, case_record, idempotency_record, marketing_keyword, form_schema TO chiyu_app;
GRANT SELECT, INSERT ON case_event, audit_log TO chiyu_app;
GRANT SELECT ON archive_item, news_item, actor, device, office TO chiyu_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO chiyu_app;
REVOKE UPDATE, DELETE, TRUNCATE ON case_event, audit_log FROM chiyu_app;

