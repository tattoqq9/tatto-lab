CREATE TABLE IF NOT EXISTS kaburio_download_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
) STRICT;

INSERT OR IGNORE INTO kaburio_download_control (id, enabled) VALUES (1, 0);
