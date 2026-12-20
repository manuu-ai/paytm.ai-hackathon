ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_paise BIGINT NOT NULL DEFAULT 1000000;
ALTER TABLE policies ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE policies ADD COLUMN IF NOT EXISTS undo_until TIMESTAMPTZ;
ALTER TABLE policies DROP CONSTRAINT IF EXISTS policies_status_check;
ALTER TABLE policies ADD CONSTRAINT policies_status_check CHECK (status IN ('active','claimed','expired','cancelled'));

CREATE TABLE IF NOT EXISTS auto_protect (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  enabled BOOLEAN NOT NULL DEFAULT false,
  monthly_cap_paise BIGINT NOT NULL DEFAULT 50000,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta_paise BIGINT NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  balance_paise BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
