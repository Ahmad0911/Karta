-- People apply to become drivers; only Karta staff approve. Approval upgrades their existing customer account.
CREATE TABLE driver_applications (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL UNIQUE REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN ('under_review','approved','rejected')),
  name             TEXT NOT NULL,
  phone            TEXT NOT NULL,
  state            TEXT NOT NULL,
  city             TEXT NOT NULL,
  vehicle          TEXT NOT NULL CHECK (vehicle IN ('motorbike','car','van','truck')),
  plate_number     TEXT NOT NULL,
  licence_number   TEXT NOT NULL,
  experience_years INTEGER NOT NULL,
  guarantor_name   TEXT NOT NULL,
  guarantor_phone  TEXT NOT NULL,
  documents        TEXT NOT NULL,                  -- file names and sizes only (see the private-storage note in the docs)
  note             TEXT,                           -- why it was rejected
  decided_by       TEXT,
  decided_at       TEXT,
  submitted_at     TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE driver_application_log (
  id              TEXT PRIMARY KEY,
  application_id  TEXT NOT NULL REFERENCES driver_applications(id),
  at              TEXT NOT NULL,
  by_email        TEXT NOT NULL,
  action          TEXT NOT NULL CHECK (action IN ('submitted','approved','rejected')),
  note            TEXT
);
CREATE INDEX driver_application_log_a ON driver_application_log(application_id, at);
