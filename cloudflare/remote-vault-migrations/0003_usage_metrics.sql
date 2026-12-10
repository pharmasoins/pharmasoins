-- Zero-PHI server-side daily usage aggregates for Pharmasoins (Cloudflare D1).
-- Stores only UTC day buckets, metric names, aggregate integer counts, and irreversible SHA-256
-- prefixes of opaque pharmacy/mailbox identifiers. Zero IP addresses, emails, phones, or patient data.
-- Apply with: npx wrangler@4 d1 execute pharmasoins-remote-vault --remote --file cloudflare/remote-vault-migrations/0003_usage_metrics.sql

CREATE TABLE IF NOT EXISTS usage_daily_counts (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, metric)
);

CREATE INDEX IF NOT EXISTS idx_usage_daily_counts_metric_day
  ON usage_daily_counts(metric, day);

CREATE TABLE IF NOT EXISTS usage_daily_actors (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  actor_hash TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  PRIMARY KEY (day, metric, actor_hash)
);

CREATE INDEX IF NOT EXISTS idx_usage_daily_actors_metric_day
  ON usage_daily_actors(metric, day);
