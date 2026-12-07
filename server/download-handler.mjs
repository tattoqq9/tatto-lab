import { reserveDownload } from "./download-quota.mjs";

export function createKaburioDownload({ artifact, versionCode }) {
  const apkPath = `/kaburio/download/${artifact.filename}`;
  const apkObjectKey = `kaburio/${versionCode}/${artifact.sha256}/${artifact.filename}`;

  return {
    apkPath,
    apkObjectKey,
    handleDownload(request, env, now = new Date()) {
      return respondToDownload(request, env, now, artifact, apkPath, apkObjectKey);
    },
  };
}

const noCache = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function deviceTestDigest(url, setting, now) {
  if (url.origin !== "https://tatto-lab.pages.dev" || url.searchParams.get("device-test") !== "1") {
    return null;
  }
  const match = /^(\d{13}):([0-9a-f]{64})$/.exec(setting ?? "");
  return match && Number(match[1]) > now.getTime() ? match[2] : null;
}

async function verifyDeviceTest(request, expectedDigest) {
  const match = /^Basic ([A-Za-z0-9+/=]{1,128})$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match) return false;

  const bytes = new TextEncoder().encode(match[1]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let difference = 0;
  for (let index = 0; index < digest.length; index++) {
    difference |= digest[index] ^ Number.parseInt(expectedDigest.slice(index * 2, index * 2 + 2), 16);
  }
  return difference === 0;
}

function parseRange(header, size) {
  if (header === null) return { offset: 0, length: size, partial: false };
  const range = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!range || (!range[1] && !range[2])) return null;
  const [, first, last] = range;
  const offset = first ? Number(first) : Math.max(0, size - Number(last));
  const end = !first || !last ? size - 1 : Math.min(Number(last), size - 1);
  return offset <= end ? { offset, length: end - offset + 1, partial: true } : null;
}

function notice(request, status, now, { resumeAt, paused = false } = {}) {
  const english = new URL(request.url).searchParams.get("lang") === "en";
  const lang = english ? "en" : "ja";
  let title = status === 429
    ? (english ? "APK download limit reached" : "APKの配布上限に達しました")
    : (english ? "APK download temporarily unavailable" : "現在APKをダウンロードできません");
  if (paused) title = english ? "APK downloads are paused" : "APKの配布を一時停止しています";
  const back = english ? "Back to KABURIO" : "KABURIOに戻る";
  const path = english ? "/en/kaburio/" : "/kaburio/";
  const headers = { ...noCache, "Content-Type": "text/html; charset=utf-8", "Content-Language": lang };
  let message = english ? "Please try again later." : "しばらくしてから再度お試しください。";

  if (resumeAt) {
    const next = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
      timeZone: "Asia/Tokyo",
      dateStyle: "long",
      timeStyle: "short",
      hourCycle: "h23",
    }).format(resumeAt);
    const time = `<time datetime="${resumeAt.toISOString()}">${next}</time>`;
    message = english ? `Downloads resume on ${time} (JST).` : `${time}（日本時間）から再開します。`;
    headers["Retry-After"] = String(Math.max(1, Math.ceil((resumeAt - now) / 1000)));
  }

  const body = `<!doctype html>
<html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${title} | KABURIO</title>
<style>
body { margin: 0; background: #f7f8f6; color: #171917; font: 1rem/1.65 system-ui, sans-serif; }
main { max-width: 36rem; margin: min(12vh, 5rem) auto; padding: 1.5rem; }
h1 { font-size: clamp(1.5rem, 5vw, 2rem); } a { color: #185f39; }
time { font-weight: 700; } a:focus-visible { outline: 2px solid #185f39; outline-offset: 4px; }
</style>
<main><p>KABURIO</p><h1>${title}</h1><p>${message}</p><a href="${path}">${back}</a></main>
</html>`;
  return new Response(request.method === "HEAD" ? null : body, { status, headers });
}

async function respondToDownload(request, env, now, artifact, apkPath, apkObjectKey) {
  const publicDownload = env.KABURIO_DOWNLOAD_ENABLED === "public";
  const url = new URL(request.url);
  if ((!publicDownload && env.KABURIO_DOWNLOAD_ENABLED !== "1") || url.pathname !== apkPath) {
    return new Response(null, { status: 404, headers: noCache });
  }
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET") {
    return new Response(null, { status: 405, headers: { ...noCache, Allow: "GET, HEAD" } });
  }

  const { bytes, filename } = artifact;
  const range = parseRange(head ? null : request.headers.get("Range"), bytes);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: { ...noCache, "Accept-Ranges": "bytes", "Content-Range": `bytes */${bytes}` },
    });
  }

  try {
    // A short-lived credential permits a device test while the public switch stays off.
    const testDigest = publicDownload ? deviceTestDigest(url, env.KABURIO_DEVICE_TEST, now) : null;
    if (testDigest && !await verifyDeviceTest(request, testDigest)) {
      return new Response(null, {
        status: 401,
        headers: { ...noCache, "WWW-Authenticate": 'Basic realm="KABURIO device test", charset="UTF-8"' },
      });
    }
    const reservation = await reserveDownload(env.KABURIO_QUOTA, now, publicDownload && !testDigest);
    if (!reservation.allowed) {
      if (reservation.paused) return notice(request, 503, now, { paused: true });
      return notice(request, 429, now, { resumeAt: reservation.resumeAt });
    }

    const { offset, length, partial } = range;
    const bucket = env.KABURIO_APKS;
    const object = head
      ? await bucket.head(apkObjectKey)
      : await bucket.get(apkObjectKey, partial ? { range: { offset, length } } : undefined);
    if (object?.size !== bytes) {
      await object?.body?.cancel();
      return notice(request, 503, now);
    }

    const headers = {
      ...noCache,
      "Accept-Ranges": "bytes",
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(length),
    };
    if (partial) headers["Content-Range"] = `bytes ${offset}-${offset + length - 1}/${bytes}`;
    return new Response(head ? null : object.body, { status: partial ? 206 : 200, headers });
  } catch {
    return notice(request, 503, now);
  }
}
