-- 0003_click_transactions — Click SHOP API payments (Prepare → Complete).
-- One row per Click payment attempt (click_trans_id). Our row id is returned to Click as
-- merchant_prepare_id (Prepare) and merchant_confirm_id (Complete).
-- While a row is 'prepared' the order is locked with payment_lock = 'click:<click_trans_id>'
-- (the same one-payment-in-flight rule as Payme). Times are Unix milliseconds, amounts tiyin.

CREATE TABLE click_transactions (
  id              INTEGER PRIMARY KEY,                -- merchant_prepare_id / merchant_confirm_id
  click_trans_id  TEXT NOT NULL UNIQUE,               -- Click payment attempt id
  click_paydoc_id TEXT NOT NULL,                      -- payment number the customer sees in SMS
  order_id        INTEGER NOT NULL REFERENCES orders (id),
  amount_tiyin    INTEGER NOT NULL CHECK (amount_tiyin > 0),
  state           TEXT NOT NULL CHECK (state IN ('prepared', 'completed', 'cancelled')),
  prepare_time    INTEGER NOT NULL,
  complete_time   INTEGER,
  cancel_time     INTEGER,
  -- Why a prepared payment was cancelled: Click's own error code from Complete (< 0), or
  -- NULL when we released it ourselves after the prepare timeout (CLICK_PREPARE_TTL_MS).
  click_error     INTEGER
);

CREATE INDEX click_transactions_order ON click_transactions (order_id);
CREATE INDEX click_transactions_prepared ON click_transactions (state, prepare_time);
-- Backstop for the order lock: never two prepared-but-not-completed Click payments per order.
CREATE UNIQUE INDEX click_transactions_one_active ON click_transactions (order_id)
  WHERE state = 'prepared';

INSERT INTO _migrations (name, applied_at) VALUES ('0003_click_transactions', strftime('%s', 'now') * 1000);
