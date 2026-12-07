export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
export const DOWNLOAD_ACTION = "kaburio_download";

export function readDownloadChallenge(env) {
  const siteKey = env.KABURIO_TURNSTILE_SITE_KEY;
  const secret = env.KABURIO_TURNSTILE_SECRET_KEY;
  const validKey = (key) => typeof key === "string"
    && /^[a-zA-Z0-9_-]{10,128}$/.test(key)
    && !/^[123]x0{15}/.test(key);
  return validKey(siteKey) && validKey(secret) ? { siteKey, secret } : null;
}

export async function verifyDownloadChallenge(challenge, token, hostname) {
  try {
    const response = await fetch(TURNSTILE_ORIGIN + "/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret: challenge.secret, response: token }),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    if (!response.ok) return "unavailable";
    const result = await response.json();
    if (result.success === true) {
      return result.hostname === hostname && result.action === DOWNLOAD_ACTION ? "accepted" : "rejected";
    }
    const errors = result["error-codes"];
    if (result.success !== false || !Array.isArray(errors)
        || errors.some((code) => ["internal-error", "missing-input-secret", "invalid-input-secret"].includes(code))) {
      return "unavailable";
    }
    return "rejected";
  } catch {
    return "unavailable";
  }
}
