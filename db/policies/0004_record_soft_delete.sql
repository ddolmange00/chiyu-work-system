DROP POLICY IF EXISTS inquiry_office ON inquiry;
DROP POLICY IF EXISTS inquiry_select_active ON inquiry;
DROP POLICY IF EXISTS inquiry_insert_office ON inquiry;
DROP POLICY IF EXISTS inquiry_update_active ON inquiry;
CREATE POLICY inquiry_select_active ON inquiry FOR SELECT USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL
);
CREATE POLICY inquiry_insert_office ON inquiry FOR INSERT WITH CHECK (
  office_id=current_setting('app.office_id')::uuid
);
CREATE POLICY inquiry_update_active ON inquiry FOR UPDATE USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid
);

DROP POLICY IF EXISTS customer_access ON customer;
DROP POLICY IF EXISTS customer_select_active ON customer;
DROP POLICY IF EXISTS customer_insert_office ON customer;
DROP POLICY IF EXISTS customer_update_active ON customer;
CREATE POLICY customer_select_active ON customer FOR SELECT USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL AND
  (current_setting('app.role')='owner' OR EXISTS (
    SELECT 1 FROM case_record c
    WHERE c.customer_id=customer.customer_id
      AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
  ))
);
CREATE POLICY customer_insert_office ON customer FOR INSERT WITH CHECK (
  office_id=current_setting('app.office_id')::uuid
);
CREATE POLICY customer_update_active ON customer FOR UPDATE USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL AND
  (current_setting('app.role')='owner' OR EXISTS (
    SELECT 1 FROM case_record c
    WHERE c.customer_id=customer.customer_id
      AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
  ))
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid
);

DROP POLICY IF EXISTS case_access ON case_record;
DROP POLICY IF EXISTS case_select_active ON case_record;
DROP POLICY IF EXISTS case_insert_access ON case_record;
DROP POLICY IF EXISTS case_update_active ON case_record;
CREATE POLICY case_select_active ON case_record FOR SELECT USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL AND
  (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid)
);
CREATE POLICY case_insert_access ON case_record FOR INSERT WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid)
);
CREATE POLICY case_update_active ON case_record FOR UPDATE USING (
  office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL AND
  (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid)
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR assigned_actor_id=current_setting('app.actor_id')::uuid)
);

DROP POLICY IF EXISTS archive_read ON archive_item;
CREATE POLICY archive_read ON archive_item FOR SELECT USING (
  deleted_at IS NULL AND (source_layer='public' OR office_id=current_setting('app.office_id')::uuid)
);
