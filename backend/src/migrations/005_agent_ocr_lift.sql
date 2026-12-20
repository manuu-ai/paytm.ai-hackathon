-- Gap 1: Multi-turn conversational policy agent sessions & messages (no direct purchase execution).
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  offer_id TEXT REFERENCES offers(id),
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','kn')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_sessions_user_idx ON agent_sessions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_messages (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','agent')),
  content TEXT NOT NULL,
  tools_used JSONB NOT NULL DEFAULT '[]',
  citations JSONB NOT NULL DEFAULT '[]',
  generated_by TEXT NOT NULL DEFAULT 'rules',
  requires_explicit_confirmation BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_messages_session_idx ON agent_messages(session_id, id ASC);

-- Gap 2: Claim invoice OCR extraction documents with explicit customer verification gate.
CREATE TABLE IF NOT EXISTS claim_documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  policy_id TEXT REFERENCES policies(id),
  claim_id TEXT REFERENCES claims(id),
  document_type TEXT NOT NULL DEFAULT 'repair_invoice',
  file_hash TEXT,
  file_bytes INT NOT NULL DEFAULT 0,
  extracted_data JSONB NOT NULL DEFAULT '{}',
  missing_fields JSONB NOT NULL DEFAULT '[]',
  confidence NUMERIC NOT NULL DEFAULT 0,
  customer_verified BOOLEAN NOT NULL DEFAULT false,
  verified_at TIMESTAMPTZ,
  generated_by TEXT NOT NULL DEFAULT 'rules',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claim_documents_user_idx ON claim_documents(user_id, created_at DESC);

-- Gap 3: Control-group holdout & abandoned-offer recovery tracking for incremental lift.
ALTER TABLE users ADD COLUMN IF NOT EXISTS experiment_group TEXT NOT NULL DEFAULT 'treatment';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_experiment_group_check;
ALTER TABLE users ADD CONSTRAINT users_experiment_group_check CHECK (experiment_group IN ('treatment','control'));

ALTER TABLE offers ADD COLUMN IF NOT EXISTS experiment_group TEXT NOT NULL DEFAULT 'treatment';
ALTER TABLE offers ADD COLUMN IF NOT EXISTS recovery_sent_at TIMESTAMPTZ;
ALTER TABLE offers ADD COLUMN IF NOT EXISTS recovered BOOLEAN NOT NULL DEFAULT false;
