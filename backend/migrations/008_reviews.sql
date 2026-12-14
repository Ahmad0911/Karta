-- Purchase-verified reviews. One per order, per thing reviewed, per customer.

CREATE TABLE reviews (
  id             TEXT PRIMARY KEY,
  target         TEXT NOT NULL CHECK (target IN ('vendor','logistics')),
  target_id      TEXT NOT NULL,                       -- a vendor's user id, or 'karta-logistics'
  target_name    TEXT NOT NULL,
  order_id       TEXT NOT NULL REFERENCES orders(id),
  author_id      TEXT NOT NULL REFERENCES users(id),
  author_label   TEXT NOT NULL,                       -- "Chidinma O." Never the email or full name
  rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('published','hidden')),
  hidden_reason  TEXT,
  reply_body     TEXT,
  reply_at       TEXT,
  created_at     TEXT NOT NULL,
  UNIQUE (order_id, target, target_id, author_id)
);
CREATE INDEX reviews_target ON reviews(target, target_id, status);
