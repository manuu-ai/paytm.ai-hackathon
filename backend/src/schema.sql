CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, phone_masked TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','kn')),
  city TEXT, kyc_status TEXT NOT NULL DEFAULT 'verified', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), merchant TEXT NOT NULL, category TEXT NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0), meta JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS consents (
  id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), purpose TEXT NOT NULL,
  granted BOOLEAN NOT NULL, text_version TEXT NOT NULL DEFAULT 'v1', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consents_user_purpose ON consents(user_id, purpose, id DESC);
CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), transaction_id TEXT NOT NULL REFERENCES transactions(id),
  moment_type TEXT NOT NULL, product_code TEXT NOT NULL, premium_paise BIGINT NOT NULL, sum_insured_paise BIGINT NOT NULL,
  language TEXT NOT NULL, message JSONB NOT NULL, rationale JSONB NOT NULL, pricing JSONB NOT NULL, generated_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'shown' CHECK (status IN ('shown','accepted','declined','expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS offers_user ON offers(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY, policy_number TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  offer_id TEXT NOT NULL UNIQUE REFERENCES offers(id), product_code TEXT NOT NULL, premium_paise BIGINT NOT NULL,
  sum_insured_paise BIGINT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','claimed','expired')),
  starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, details JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, policy_id TEXT NOT NULL REFERENCES policies(id), user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('parametric','damage')),
  status TEXT NOT NULL CHECK (status IN ('auto_approved','pending_review','approved','rejected')),
  claimed_paise BIGINT NOT NULL, payout_paise BIGINT NOT NULL DEFAULT 0, decision JSONB NOT NULL, evidence JSONB NOT NULL DEFAULT '{}',
  fraud_score NUMERIC NOT NULL DEFAULT 0, invoice_hash TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ, reviewed_by TEXT, review_note TEXT
);
CREATE TABLE IF NOT EXISTS flight_events (
  id BIGSERIAL PRIMARY KEY, flight_no TEXT NOT NULL, delay_minutes INT NOT NULL DEFAULT 0, cancelled BOOLEAN NOT NULL DEFAULT false,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}', ts TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL, scope TEXT NOT NULL, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (key, scope)
);
CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_no_change ON audit_log;
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_immutable();

-- v2: wallet, auto-protect, undo window
ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_paise BIGINT NOT NULL DEFAULT 1000000;
ALTER TABLE policies ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE policies ADD COLUMN IF NOT EXISTS undo_until TIMESTAMPTZ;
ALTER TABLE policies DROP CONSTRAINT IF EXISTS policies_status_check;
ALTER TABLE policies ADD CONSTRAINT policies_status_check CHECK (status IN ('active','claimed','expired','cancelled'));
CREATE TABLE IF NOT EXISTS auto_protect (
  user_id TEXT PRIMARY KEY REFERENCES users(id), enabled BOOLEAN NOT NULL DEFAULT false,
  monthly_cap_paise BIGINT NOT NULL DEFAULT 50000, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), delta_paise BIGINT NOT NULL,
  reason TEXT NOT NULL, ref TEXT, balance_paise BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
