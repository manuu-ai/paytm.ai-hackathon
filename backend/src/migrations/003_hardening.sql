-- Sequence for collision-free policy numbers (replaces Math.random()).
CREATE SEQUENCE IF NOT EXISTS policy_number_seq START 100001;

-- Defense-in-depth: wallet balance can never go negative at the storage layer.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_wallet_non_negative') THEN
    ALTER TABLE users ADD CONSTRAINT users_wallet_non_negative CHECK (wallet_paise >= 0);
  END IF;
END $$;

-- Two-phase atomic idempotency tracking with payload hash mismatch detection.
ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed';
ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS request_hash TEXT;
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_status_check;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_status_check CHECK (status IN ('in_progress','completed'));

-- Prevent two approved/auto-approved claims from reusing the same invoice hash.
CREATE UNIQUE INDEX IF NOT EXISTS claims_unique_paid_invoice
  ON claims(invoice_hash)
  WHERE invoice_hash IS NOT NULL AND status IN ('auto_approved','approved');

-- Fast lookup for open/paid claims on a policy (used by undo guard and double-claim checks).
CREATE INDEX IF NOT EXISTS claims_policy_active_idx
  ON claims(policy_id)
  WHERE status IN ('pending_review','approved','auto_approved');
