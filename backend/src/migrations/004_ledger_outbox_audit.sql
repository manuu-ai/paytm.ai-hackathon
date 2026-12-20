-- Double-entry accounting ledger: every financial event posts balanced debits and credits.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  journal_id TEXT NOT NULL,
  account TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('debit','credit')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  reason TEXT NOT NULL,
  ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_entries_journal_idx ON ledger_entries(journal_id);
CREATE INDEX IF NOT EXISTS ledger_entries_account_idx ON ledger_entries(account, created_at DESC);

-- Deferred constraint trigger enforces SUM(debits) == SUM(credits) per journal_id at commit time.
CREATE OR REPLACE FUNCTION verify_journal_balance() RETURNS trigger AS $$
DECLARE
  v_journal_id TEXT;
  v_debits BIGINT;
  v_credits BIGINT;
  v_count INT;
BEGIN
  v_journal_id := COALESCE(NEW.journal_id, OLD.journal_id);
  SELECT
    count(*)::int,
    COALESCE(sum(amount_paise) FILTER (WHERE direction = 'debit'), 0)::bigint,
    COALESCE(sum(amount_paise) FILTER (WHERE direction = 'credit'), 0)::bigint
  INTO v_count, v_debits, v_credits
  FROM ledger_entries
  WHERE journal_id = v_journal_id;

  IF v_count > 0 AND v_debits <> v_credits THEN
    RAISE EXCEPTION 'Unbalanced ledger journal %: debits=% credits=%', v_journal_id, v_debits, v_credits;
  END IF;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_journal_balanced ON ledger_entries;
CREATE CONSTRAINT TRIGGER ledger_journal_balanced
  AFTER INSERT OR UPDATE OR DELETE ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION verify_journal_balance();

-- Transactional outbox for reliable async event publishing with exponential backoff and DLQ.
CREATE TABLE IF NOT EXISTS outbox_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','delivered','dead')),
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox_events(status, next_attempt_at, id);

-- Scalable sharded audit chain: existing rows remain in 'global'; new rows shard across 16 chains.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS chain_id TEXT NOT NULL DEFAULT 'global';
CREATE INDEX IF NOT EXISTS audit_log_chain_id_idx ON audit_log(chain_id, id);
