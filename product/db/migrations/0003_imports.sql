CREATE TABLE IF NOT EXISTS import_batch (
  batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  filename text NOT NULL,
  file_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('staged','committed','failed')),
  total_rows int NOT NULL DEFAULT 0,
  ready_rows int NOT NULL DEFAULT 0,
  invalid_rows int NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES actor,
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  UNIQUE (office_id,file_hash)
);

CREATE TABLE IF NOT EXISTS import_row (
  row_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES import_batch,
  office_id uuid NOT NULL REFERENCES office,
  row_number int NOT NULL,
  raw_payload jsonb NOT NULL,
  normalized_payload jsonb,
  state text NOT NULL CHECK (state IN ('invalid','ready','committed')),
  errors text[] NOT NULL DEFAULT '{}',
  created_inquiry_id uuid REFERENCES inquiry,
  UNIQUE (batch_id,row_number)
);

