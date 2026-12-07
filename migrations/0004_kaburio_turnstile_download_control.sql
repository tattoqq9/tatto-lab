CREATE TABLE IF NOT EXISTS kaburio_turnstile_download_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

-- Older Pages deployments still read their own switches. Leave those off.
INSERT OR IGNORE INTO kaburio_turnstile_download_control (id, enabled) VALUES (1, 0);
