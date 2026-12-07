const cookieName = "__Secure-kaburio-download";
const sessionSeconds = 15 * 60;
const encoder = new TextEncoder();

const toHex = (bytes) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (byte) => Number.parseInt(byte, 16));

export function readDownloadCredentials(setting) {
  const match = /^([a-f0-9]{64}):([a-f0-9]{64})$/.exec(setting ?? "");
  return match ? { passwordHash: fromHex(match[1]), signingKey: fromHex(match[2]) } : null;
}

export async function matchesDownloadPassword(request, url, credentials) {
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0];
  if (request.headers.get("Origin") !== url.origin || contentType !== "application/x-www-form-urlencoded" || !request.body) {
    return false;
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let data = "";
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > 512) {
      await reader.cancel();
      return false;
    }
    data += decoder.decode(part.value, { stream: true });
  }
  const password = new URLSearchParams(data + decoder.decode()).get("password");
  if (!password || password.length > 128) return false;

  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(password)));
  let difference = 0;
  for (let index = 0; index < hash.length; index++) {
    difference |= hash[index] ^ credentials.passwordHash[index];
  }
  return difference === 0;
}

function sessionKey(credentials, usage) {
  return crypto.subtle.importKey("raw", credentials.signingKey, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function createDownloadSession(credentials, now) {
  const expires = now.getTime() + sessionSeconds * 1000;
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = expires + "." + nonce;
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(credentials, "sign"), encoder.encode(payload));
  return cookieName + "=" + payload + "." + toHex(signature)
    + "; Max-Age=" + sessionSeconds + "; Path=/kaburio/download/; Secure; HttpOnly; SameSite=Strict";
}

export async function hasDownloadSession(request, credentials, now) {
  const cookie = request.headers.get("Cookie")?.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + "="));
  const match = /^(\d{13}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(cookie?.slice(cookieName.length + 1) ?? "");
  if (!match || Number(match[1].split(".")[0]) <= now.getTime()) return false;
  return crypto.subtle.verify("HMAC", await sessionKey(credentials, "verify"), fromHex(match[2]), encoder.encode(match[1]));
}
