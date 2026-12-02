-- 0002_invoice_drafts — /invoice previews waiting for the manager's ✅ / ❌.
-- A draft holds the parsed command until its initiator confirms it; only then is the order
-- created (through the same createOrder as `npm run invoice:create`). A button works once:
-- the decision is one conditional UPDATE ... WHERE status = 'pending' AND initiator_id = ?.
-- Times are Unix milliseconds, amounts tiyin.

CREATE TABLE invoice_drafts (
  id              TEXT PRIMARY KEY,                   -- random, base64url; sent in callback_data
  chat_id         TEXT NOT NULL,
  initiator_id    INTEGER NOT NULL,                   -- Telegram user id of the manager
  initiator_name  TEXT NOT NULL,
  amount_tiyin    INTEGER NOT NULL CHECK (amount_tiyin > 0),
  customer_name   TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'confirmed', 'rejected', 'failed')),
  order_id        INTEGER REFERENCES orders (id),     -- set once the order exists
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER
);

CREATE INDEX invoice_drafts_created ON invoice_drafts (created_at);

INSERT INTO _migrations (name, applied_at) VALUES ('0002_invoice_drafts', strftime('%s', 'now') * 1000);
