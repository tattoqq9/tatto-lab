CREATE TABLE IF NOT EXISTS kaburio_download_rate_windows (
  expires_at INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('signin', 'download')),
  client_tag TEXT NOT NULL,
  hits INTEGER NOT NULL CHECK (hits > 0),
  PRIMARY KEY (expires_at, action, client_tag)
) WITHOUT ROWID;
