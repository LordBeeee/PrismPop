PRAGMA foreign_keys = ON;

CREATE TABLE owner (
  id INTEGER PRIMARY KEY CHECK(id=1), email TEXT NOT NULL,
  access_key_hash TEXT NOT NULL, totp_secret_enc TEXT NOT NULL, totp_iv TEXT NOT NULL,
  last_totp_counter INTEGER NOT NULL DEFAULT -1, created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, stepup_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE auth_attempts (id TEXT PRIMARY KEY, key TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL);
CREATE INDEX idx_attempt_key_time ON auth_attempts(key,at);
CREATE INDEX idx_attempt_time ON auth_attempts(at);
CREATE TABLE auth_locks (key TEXT PRIMARY KEY, until_at INTEGER NOT NULL);
CREATE TABLE email_codes (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_email_session_time ON email_codes(session_id,created_at);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL, tiktok_username TEXT, email_note TEXT,
  phone_note TEXT, notes TEXT, tags TEXT NOT NULL DEFAULT '[]',
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh', status TEXT NOT NULL DEFAULT 'disconnected',
  password_enc TEXT, password_iv TEXT, tiktok_open_id TEXT,
  access_token_enc TEXT, access_iv TEXT, refresh_token_enc TEXT, refresh_iv TEXT,
  access_expires_at INTEGER, refresh_expires_at INTEGER, scopes TEXT,
  auto_post INTEGER NOT NULL DEFAULT 0, approval_mode TEXT NOT NULL DEFAULT 'auto',
  consent_at INTEGER, consent_text_version TEXT,
  caption_template TEXT NOT NULL DEFAULT '{title} #fyp',
  privacy_preference TEXT NOT NULL DEFAULT 'PUBLIC_TO_EVERYONE,MUTUAL_FOLLOW_FRIENDS,SELF_ONLY',
  disable_comment INTEGER NOT NULL DEFAULT 0, disable_duet INTEGER NOT NULL DEFAULT 1,
  disable_stitch INTEGER NOT NULL DEFAULT 1, max_posts_per_day INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE time_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  local_time TEXT NOT NULL, days_mask INTEGER NOT NULL DEFAULT 127, enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(account_id,local_time)
);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  map_kind TEXT NOT NULL, seed INTEGER NOT NULL, params_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', claimed_by TEXT, lease_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE videos (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  map_id TEXT NOT NULL, effective_seed INTEGER NOT NULL, ring_limit INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL, explode_ms INTEGER, size_bytes INTEGER NOT NULL,
  r2_key TEXT, title TEXT, status TEXT NOT NULL DEFAULT 'ready',
  sim_params_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE posts (
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL UNIQUE REFERENCES videos(id),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scheduled_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',
  attempts INTEGER NOT NULL DEFAULT 0, publish_id TEXT, tiktok_post_id TEXT, share_url TEXT,
  privacy_level TEXT, error_code TEXT, error_message TEXT,
  published_at INTEGER, delete_after INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX idx_posts_due ON posts(status,scheduled_at);
CREATE TABLE stats_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tiktok_video_id TEXT, taken_at INTEGER NOT NULL, followers INTEGER,
  likes_total INTEGER, video_count INTEGER, views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER
);
CREATE INDEX idx_stats_acc_time ON stats_snapshots(account_id,taken_at);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT, detail TEXT
);
CREATE INDEX idx_audit_at ON audit_log(at);
