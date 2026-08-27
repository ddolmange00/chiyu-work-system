ALTER TABLE inquiry
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES actor,
  ADD COLUMN IF NOT EXISTS deletion_reason text;

ALTER TABLE customer
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES actor,
  ADD COLUMN IF NOT EXISTS deletion_reason text;

ALTER TABLE case_record
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES actor,
  ADD COLUMN IF NOT EXISTS deletion_reason text;

ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES actor,
  ADD COLUMN IF NOT EXISTS deletion_reason text;

ALTER TABLE customer DROP CONSTRAINT IF EXISTS customer_office_id_phone_bidx_key;
CREATE UNIQUE INDEX IF NOT EXISTS customer_office_phone_active_uidx
  ON customer(office_id,phone_bidx) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS inquiry_active_idx
  ON inquiry(office_id,created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS case_record_active_idx
  ON case_record(office_id,created_at DESC) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION soft_delete_inquiry(p_inquiry_id uuid,p_reason text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public
SET row_security=off
AS $$
DECLARE affected integer;
BEGIN
  IF current_setting('app.role') <> 'owner' THEN RAISE EXCEPTION 'owner role required' USING ERRCODE='42501'; END IF;
  UPDATE inquiry SET deleted_at=now(),deleted_by=current_setting('app.actor_id')::uuid,deletion_reason=p_reason,updated_at=now()
    WHERE inquiry_id=p_inquiry_id AND office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL AND status<>'converted';
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END $$;

CREATE OR REPLACE FUNCTION soft_delete_case_bundle(p_case_id uuid,p_reason text)
RETURNS TABLE(customer_id uuid,customer_deleted boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public
SET row_security=off
AS $$
DECLARE target_customer uuid; delete_customer boolean;
BEGIN
  IF current_setting('app.role') <> 'owner' THEN RAISE EXCEPTION 'owner role required' USING ERRCODE='42501'; END IF;
  SELECT c.customer_id INTO target_customer FROM case_record c
    WHERE c.case_id=p_case_id AND c.office_id=current_setting('app.office_id')::uuid AND c.deleted_at IS NULL FOR UPDATE;
  IF target_customer IS NULL THEN RETURN; END IF;
  UPDATE archive_item SET deleted_at=now(),deleted_by=current_setting('app.actor_id')::uuid,deletion_reason=p_reason
    WHERE source_layer='office' AND office_id=current_setting('app.office_id')::uuid AND source_payload->>'case_id'=p_case_id::text AND deleted_at IS NULL;
  UPDATE calendar_event SET status='cancelled',cancelled_at=now(),updated_at=now()
    WHERE office_id=current_setting('app.office_id')::uuid AND case_id=p_case_id AND status='active';
  UPDATE inquiry SET deleted_at=now(),deleted_by=current_setting('app.actor_id')::uuid,deletion_reason=p_reason,updated_at=now()
    WHERE office_id=current_setting('app.office_id')::uuid AND converted_case_id=p_case_id AND deleted_at IS NULL;
  UPDATE case_record SET deleted_at=now(),deleted_by=current_setting('app.actor_id')::uuid,deletion_reason=p_reason,closed_at=coalesce(closed_at,now()),updated_at=now()
    WHERE case_id=p_case_id;
  SELECT NOT EXISTS(SELECT 1 FROM case_record c WHERE c.customer_id=target_customer AND c.deleted_at IS NULL) INTO delete_customer;
  IF delete_customer THEN
    UPDATE customer SET deleted_at=now(),deleted_by=current_setting('app.actor_id')::uuid,deletion_reason=p_reason,updated_at=now()
      WHERE customer.customer_id=target_customer AND office_id=current_setting('app.office_id')::uuid AND deleted_at IS NULL;
  END IF;
  RETURN QUERY SELECT target_customer,delete_customer;
END $$;

REVOKE ALL ON FUNCTION soft_delete_inquiry(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION soft_delete_case_bundle(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION soft_delete_inquiry(uuid,text) TO chiyu_app;
GRANT EXECUTE ON FUNCTION soft_delete_case_bundle(uuid,text) TO chiyu_app;
