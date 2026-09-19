ALTER TABLE customer
  ADD COLUMN IF NOT EXISTS age_band text,
  ADD COLUMN IF NOT EXISTS residence_region_enc jsonb,
  ADD COLUMN IF NOT EXISTS occupation_enc jsonb,
  ADD COLUMN IF NOT EXISTS workplace_enc jsonb;

DO $$ BEGIN
  ALTER TABLE customer ADD CONSTRAINT customer_age_band_check
    CHECK (age_band IS NULL OR age_band IN ('20대 이하','30대','40대','50대','60대','70대 이상','미확인'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE case_record
  ADD COLUMN IF NOT EXISTS contract_date date,
  ADD COLUMN IF NOT EXISTS intake_facts_enc jsonb;
