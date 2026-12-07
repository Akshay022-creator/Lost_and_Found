-- =============================================
-- Campus Lost & Found — PostgreSQL Schema
-- =============================================

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  dept TEXT NOT NULL DEFAULT 'Campus Member',
  created_at DATE NOT NULL DEFAULT CURRENT_DATE
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('Lost', 'Found')),
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Claim Pending', 'Returned')),
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  date DATE NOT NULL,
  description TEXT NOT NULL,
  contact TEXT NOT NULL,
  phone TEXT DEFAULT '',
  photo TEXT DEFAULT '',
  is_urgent BOOLEAN NOT NULL DEFAULT FALSE,
  reported_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at DATE NOT NULL DEFAULT CURRENT_DATE
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  proof TEXT NOT NULL,
  phone TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  submitted_at DATE NOT NULL DEFAULT CURRENT_DATE,
  UNIQUE (item_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
CREATE INDEX IF NOT EXISTS idx_items_type ON items(type);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
CREATE INDEX IF NOT EXISTS idx_claims_item_id ON claims(item_id);
CREATE INDEX IF NOT EXISTS idx_claims_user_id ON claims(user_id);
