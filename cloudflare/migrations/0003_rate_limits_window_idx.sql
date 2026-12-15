-- Index window_start so scheduled cleanup DELETE FROM relay_rate_limits WHERE window_start < ?
-- uses a B-tree range seek instead of scanning every active rate-limit bucket row.
CREATE INDEX IF NOT EXISTS relay_rate_limits_window
  ON relay_rate_limits(window_start);
