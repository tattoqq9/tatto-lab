import { isDownloadEnabled } from "./download-quota.mjs";

const rules = {
  signin: { minutes: 5, limit: 5 },
  download: { minutes: 10, limit: 20 },
};

const reserveSql = `
INSERT INTO kaburio_download_rate_windows (expires_at, action, client_tag, hits)
SELECT ?, ?, ?, 1
WHERE EXISTS (SELECT 1 FROM kaburio_turnstile_download_control WHERE id = 1 AND enabled = 1)
ON CONFLICT(expires_at, action, client_tag) DO UPDATE SET hits = hits + 1
WHERE hits < ?
RETURNING hits
`;
const cleanupSql = `
DELETE FROM kaburio_download_rate_windows
WHERE (expires_at, action, client_tag) IN (
  SELECT expires_at, action, client_tag FROM kaburio_download_rate_windows
  WHERE expires_at <= ? ORDER BY expires_at, action, client_tag LIMIT 4
)
`;

function clientNetwork(request) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(ip)) {
    const octets = ip.split(".").map(Number);
    return octets.every((octet) => octet <= 255) ? octets.join(".") : null;
  }
  if (!ip.includes(":") || !/^[\da-f:.]{2,45}$/i.test(ip)) return null;

  let ipv6;
  try {
    ipv6 = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
  } catch {
    return null;
  }
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ipv6);
  if (mapped) {
    return mapped.slice(1).flatMap((part) => {
      const number = Number.parseInt(part, 16);
      return [number >> 8, number & 255];
    }).join(".");
  }
  const [left, right] = ipv6.split("::");
  const leading = left ? left.split(":") : [];
  const trailing = right ? right.split(":") : [];
  const groups = right === undefined ? leading
    : [...leading, ...Array(8 - leading.length - trailing.length).fill("0"), ...trailing];
  return groups.slice(0, 4).join(":") + "::/64";
}

export async function reserveClientRequest(db, request, credentials, now, action) {
  const network = clientNetwork(request);
  if (!network) return { unavailable: true };
  const { minutes, limit } = rules[action];
  const time = now.getTime();
  const duration = minutes * 60_000;
  const expires = (Math.floor(time / duration) + 1) * duration;
  // Separate the HMAC namespace from sessions and rotate the identifier with each window.
  const key = await crypto.subtle.importKey("raw", credentials.signingKey,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const input = new TextEncoder().encode(`kaburio-client-rate-v1:${action}:${expires}:${network}`);
  const tag = new Uint8Array(await crypto.subtle.sign("HMAC", key, input));
  const clientTag = Array.from(tag, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const [reservation] = await db.batch([
    db.prepare(reserveSql).bind(expires, action, clientTag, limit),
    db.prepare(cleanupSql).bind(time),
  ]);
  if (reservation.results.length === 1) return { allowed: true };
  if (!await isDownloadEnabled(db)) return { paused: true };
  return { resumeAt: new Date(expires) };
}
