-- One delivery job per vendor order, assigned to a driver by Karta operations.

CREATE TABLE deliveries (
  id               TEXT PRIMARY KEY,
  vendor_order_id  TEXT NOT NULL UNIQUE REFERENCES vendor_orders(id),
  driver_id        TEXT REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN ('unassigned','assigned','picked_up','in_transit','out_for_delivery','delivered','failed')),
  scheduled_for    TEXT,
  assigned_at      TEXT,
  handling_note    TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  failure_reason   TEXT,
  failure_note     TEXT,
  -- the code the customer reads out to the driver. Only a hash is stored; the driver never sees it.
  code_hash        TEXT,
  code_salt        TEXT,
  code_wrong       INTEGER NOT NULL DEFAULT 0,
  proof_recipient  TEXT,
  proof_note       TEXT,
  proof_photo      TEXT,
  delivered_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX deliveries_driver ON deliveries(driver_id, status);

CREATE TABLE delivery_events (
  id           TEXT PRIMARY KEY,
  delivery_id  TEXT NOT NULL REFERENCES deliveries(id),
  status       TEXT NOT NULL,
  at           TEXT NOT NULL,
  by_user_id   TEXT,
  note         TEXT
);
CREATE INDEX delivery_events_d ON delivery_events(delivery_id, at);
