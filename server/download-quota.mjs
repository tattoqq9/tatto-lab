export const DAILY_REQUEST_LIMIT = 1_000;
export const MONTHLY_REQUEST_LIMIT = 10_000;

// The same SQLite write checks availability and both limits before reserving a slot.
function reservationSql(gate) {
  return `
INSERT INTO kaburio_download_quota (id, utc_day, daily_requests, monthly_requests)
SELECT 1, ?, 1, 1 WHERE ${gate}
ON CONFLICT(id) DO UPDATE SET
  utc_day = excluded.utc_day,
  daily_requests = CASE WHEN excluded.utc_day = utc_day THEN daily_requests + 1 ELSE 1 END,
  monthly_requests = CASE
    WHEN substr(excluded.utc_day, 1, 7) = substr(utc_day, 1, 7) THEN monthly_requests + 1
    ELSE 1
  END
WHERE excluded.utc_day >= utc_day
  AND (excluded.utc_day > utc_day OR daily_requests < ?)
  AND (substr(excluded.utc_day, 1, 7) > substr(utc_day, 1, 7) OR monthly_requests < ?)
RETURNING id
`;
}

const previewReservation = reservationSql("1");
const publicReservation = reservationSql(
  "EXISTS (SELECT 1 FROM kaburio_turnstile_download_control WHERE id = 1 AND enabled = 1)",
);
const quotaSql = "SELECT utc_day, daily_requests, monthly_requests FROM kaburio_download_quota WHERE id = 1";
const availabilitySql = "SELECT enabled FROM kaburio_turnstile_download_control WHERE id = 1";

export async function isDownloadEnabled(db) {
  const [availability] = await db.batch([db.prepare(availabilitySql)]);
  return availability.results[0]?.enabled === 1;
}

export async function reserveDownload(db, now, publicDownload = false) {
  const utcDay = now.toISOString().slice(0, 10);
  const statements = [
    db.prepare(publicDownload ? publicReservation : previewReservation)
      .bind(utcDay, DAILY_REQUEST_LIMIT, MONTHLY_REQUEST_LIMIT),
    db.prepare(quotaSql),
  ];
  if (publicDownload) statements.push(db.prepare(availabilitySql));
  const [reservation, current, availability] = await db.batch(statements);
  if (reservation.results.length === 1) return { allowed: true };
  if (publicDownload && availability.results[0]?.enabled !== 1) {
    return { allowed: false, paused: true };
  }

  const [quota] = current.results;
  if (!quota || quota.utc_day > utcDay) {
    throw new Error("Download quota clock is behind the last reservation.");
  }
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const dailyBlocked = quota.utc_day === utcDay && quota.daily_requests >= DAILY_REQUEST_LIMIT;
  const monthlyBlocked = quota.utc_day.slice(0, 7) === utcDay.slice(0, 7)
    && quota.monthly_requests >= MONTHLY_REQUEST_LIMIT;
  if (!dailyBlocked && !monthlyBlocked) {
    throw new Error("No exhausted download quota was found.");
  }
  return { allowed: false, resumeAt: new Date(monthlyBlocked ? nextMonth : nextDay) };
}
