-- Returns and refunds. A return deals with ONE vendor's items from ONE order.

CREATE TABLE returns (
  id                     TEXT PRIMARY KEY,
  number                 TEXT NOT NULL UNIQUE,
  order_id               TEXT NOT NULL REFERENCES orders(id),
  vendor_id              TEXT NOT NULL REFERENCES users(id),
  customer_id            TEXT NOT NULL REFERENCES users(id),
  reason                 TEXT NOT NULL CHECK (reason IN ('damaged','defective','not_as_described','wrong_item','other')),
  details                TEXT NOT NULL,
  photos                 TEXT NOT NULL DEFAULT '[]',
  status                 TEXT NOT NULL CHECK (status IN ('requested','approved','rejected','escalated','received','refunded','closed')),
  vendor_note            TEXT,
  customer_note          TEXT,
  admin_note             TEXT,
  refund_claimed         INTEGER NOT NULL DEFAULT 0,       -- stops a double click paying twice
  refund_amount_kobo     INTEGER,
  refund_status          TEXT CHECK (refund_status IN ('pending','completed')),
  refund_includes_delivery INTEGER NOT NULL DEFAULT 0,
  refund_at              TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);
CREATE INDEX returns_customer ON returns(customer_id, created_at);
CREATE INDEX returns_vendor ON returns(vendor_id, created_at);
CREATE INDEX returns_order ON returns(order_id);

CREATE TABLE return_lines (
  id               TEXT PRIMARY KEY,
  return_id        TEXT NOT NULL REFERENCES returns(id),
  listing_id       TEXT NOT NULL REFERENCES listings(id),
  name             TEXT NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty > 0),
  unit_price_kobo  INTEGER NOT NULL
);

CREATE TABLE return_events (
  id         TEXT PRIMARY KEY,
  return_id  TEXT NOT NULL REFERENCES returns(id),
  at         TEXT NOT NULL,
  by_role    TEXT NOT NULL CHECK (by_role IN ('customer','vendor','admin','system')),
  action     TEXT NOT NULL,
  note       TEXT
);
CREATE INDEX return_events_r ON return_events(return_id, at);

-- Bookkeeping for refunds that come from returns, so payouts know which refunds are already accounted for.
ALTER TABLE orders ADD COLUMN return_refunded_kobo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN delivery_refunded    INTEGER NOT NULL DEFAULT 0;
