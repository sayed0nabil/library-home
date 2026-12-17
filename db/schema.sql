-- ============================================================
-- schema.sql  -  library-db
-- Safe to run more than once (every statement uses IF NOT EXISTS).
-- ============================================================

-- Categories (sections of the library).
-- notes = JSON array of text lines shown under the category title (usually "[]").
CREATE TABLE IF NOT EXISTS categories (
  id          TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE,
  notes       TEXT    NOT NULL DEFAULT '[]',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Books. Each book is stored ONCE, even if it belongs to several categories.
CREATE TABLE IF NOT EXISTS books (
  id                 TEXT    PRIMARY KEY,
  name               TEXT    NOT NULL,
  author             TEXT    NOT NULL DEFAULT '',
  suggestions_count  INTEGER NOT NULL DEFAULT 0 CHECK (suggestions_count >= 0),
  description        TEXT    NOT NULL DEFAULT '',
  roadmap_image      TEXT    NOT NULL DEFAULT '',
  notes              TEXT    NOT NULL DEFAULT '',
  created_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- The same book cannot be stored twice (same name + same author).
CREATE UNIQUE INDEX IF NOT EXISTS ux_books_name_author ON books (name, author);

-- Many-to-many link between books and categories.
-- position            = order of the book inside the category.
-- suggestions_count / notes / description = optional values that apply ONLY to this
--                       category (NULL means "use the value stored on the book").
CREATE TABLE IF NOT EXISTS book_categories (
  book_id            TEXT    NOT NULL REFERENCES books (id)      ON DELETE CASCADE,
  category_id        TEXT    NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  position           INTEGER NOT NULL DEFAULT 0,
  suggestions_count  INTEGER CHECK (suggestions_count IS NULL OR suggestions_count >= 0),
  notes              TEXT,
  description        TEXT,
  PRIMARY KEY (book_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_book_categories_category ON book_categories (category_id, position);
CREATE INDEX IF NOT EXISTS idx_book_categories_book     ON book_categories (book_id);

-- Admin login sessions. Only a keyed hash of the cookie token is stored.
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash  TEXT    PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions (expires_at);

-- Failed login attempts (used to slow down password guessing).
CREATE TABLE IF NOT EXISTS login_attempts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ip            TEXT    NOT NULL,
  attempted_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts (ip, attempted_at);
