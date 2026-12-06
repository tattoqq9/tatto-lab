CREATE TABLE IF NOT EXISTS kaburio_download_quota (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  utc_day TEXT NOT NULL,
  daily_requests INTEGER NOT NULL CHECK (daily_requests >= 0),
  monthly_requests INTEGER NOT NULL CHECK (monthly_requests >= 0)
) STRICT;
