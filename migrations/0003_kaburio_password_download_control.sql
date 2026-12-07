-- Keep the older Pages deployments paused when password-protected distribution opens.
CREATE TABLE IF NOT EXISTS kaburio_password_download_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

INSERT OR IGNORE INTO kaburio_password_download_control (id, enabled) VALUES (1, 0);
