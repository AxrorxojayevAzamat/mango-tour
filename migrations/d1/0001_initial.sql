-- 0001_initial — orders (provider-agnostic) and Payme transactions.
-- All times are Unix milliseconds. All amounts are tiyin (1 so'm = 100 tiyin).
-- Applied with `npm run db:migrate` (remote) / `npm run db:migrate:local`; the last statement
-- records the migration in _migrations, so a file is applied exactly once.

CREATE TABLE IF NOT EXISTS _migrations (
  name       TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE orders (
  id              INTEGER PRIMARY KEY,                -- internal; never shown to customers
  code            TEXT NOT NULL UNIQUE                -- public invoice number, ^[A-Z2-7]{8}$
                  CHECK (length(code) = 8),
  amount_tiyin    INTEGER NOT NULL CHECK (amount_tiyin > 0),
  customer_name   TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'paid', 'cancelled', 'expired')),
  paid_via        TEXT CHECK (paid_via IN ('payme', 'click')),
  -- '<provider>:<transaction id>' while a payment is in flight; NULL otherwise.
  -- At most one active payment per order, for every provider (lockOrderForPayment).
  payment_lock    TEXT,
  created_by_id   INTEGER NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  paid_at         INTEGER,
  cancelled_at    INTEGER
);

CREATE INDEX orders_status_created ON orders (status, created_at);

CREATE TABLE payme_transactions (
  id           INTEGER PRIMARY KEY,                   -- our transaction number ("transaction")
  payme_id     TEXT NOT NULL UNIQUE,                  -- Payme transaction id (params.id)
  order_id     INTEGER NOT NULL REFERENCES orders (id),
  amount_tiyin INTEGER NOT NULL CHECK (amount_tiyin > 0),
  state        INTEGER NOT NULL CHECK (state IN (1, 2, -1, -2)),
  payme_time   INTEGER NOT NULL,                      -- params.time: timeout + GetStatement
  create_time  INTEGER NOT NULL,
  perform_time INTEGER,
  cancel_time  INTEGER,
  reason       INTEGER
);

CREATE INDEX payme_transactions_order ON payme_transactions (order_id);
CREATE INDEX payme_transactions_time ON payme_transactions (payme_time);
-- Backstop for the order lock: never two created-but-unperformed Payme transactions per order.
CREATE UNIQUE INDEX payme_transactions_one_active ON payme_transactions (order_id) WHERE state = 1;

INSERT INTO _migrations (name, applied_at) VALUES ('0001_initial', strftime('%s', 'now') * 1000);
