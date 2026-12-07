import { createDownloadSession, hasDownloadSession, matchesDownloadPassword, readDownloadCredentials } from "./download-access.mjs";
import { isDownloadEnabled, reserveDownload } from "./download-quota.mjs";

export const chromeDownloadNotice = {
  ja: "ChromeでAPKのダウンロード確認が表示される場合があります。",
  en: "Chrome may ask you to confirm the APK download.",
};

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

function parseRange(header, size) {
  if (header === null) return { offset: 0, length: size, partial: false };
  const range = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!range || (!range[1] && !range[2])) return null;
  const [, first, last] = range;
  const offset = first ? Number(first) : Math.max(0, size - Number(last));
  const end = !first || !last ? size - 1 : Math.min(Number(last), size - 1);
  return offset <= end ? { offset, length: end - offset + 1, partial: true } : null;
}

function notice(request, status, now, { resumeAt, paused = false, passwordForm = false } = {}) {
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

  if (passwordForm) {
    const passwordLabel = english ? "Download password" : "ダウンロード用パスワード";
    const downloadLabel = english ? "Download APK" : "APKをダウンロード";
    title = passwordLabel;
    const error = status === 401
      ? (english ? "The password is incorrect." : "パスワードが正しくありません。")
      : "";
    // Chrome needs the same-origin Origin header on the password form POST.
    headers["Referrer-Policy"] = "same-origin";
    headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
    message = `<form method="post" aria-label="${passwordLabel}">
<label for="password">${passwordLabel}</label>
<input id="password" name="password" type="password" required maxlength="128" autocomplete="current-password">
${error ? `<p role="alert">${error}</p>` : ""}
<button type="submit" aria-describedby="chrome-download-note">${downloadLabel}</button>
<p id="chrome-download-note" class="download-note">${chromeDownloadNotice[lang]}</p>
<a href="${path}#setup">${english ? "Installation steps" : "インストール手順"}</a>
</form>`;
  }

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
form { display: grid; gap: .65rem; max-width: 24rem; margin: 1.4rem 0; }
input, button { font: inherit; padding: .65rem .8rem; border-radius: .45rem; }
input { min-width: 0; border: 1px solid #65756d; }
button { border: 0; color: #fff; background: #185f39; cursor: pointer; }
form p { margin: 0; }
form [role="alert"] { color: #8e2525; }
.download-note { color: #45544c; font-size: .9rem; }
</style>
<main><p>KABURIO</p><h1>${title}</h1>${passwordForm ? message : `<p>${message}</p>`}<a href="${path}">${back}</a></main>
</html>`;
  return new Response(request.method === "HEAD" ? null : body, { status, headers });
}

async function requireDownloadPassword(request, url, env, now, signIn) {
  const credentials = readDownloadCredentials(env.KABURIO_DOWNLOAD_AUTH);
  if (!signIn && credentials && await hasDownloadSession(request, credentials, now)) return null;
  if (!await isDownloadEnabled(env.KABURIO_QUOTA)) return notice(request, 503, now, { paused: true });
  if (!credentials) return notice(request, 503, now);
  if (!signIn) return notice(request, 200, now, { passwordForm: true });
  if (!await matchesDownloadPassword(request, url, credentials)) {
    return notice(request, 401, now, { passwordForm: true });
  }

  const location = url.pathname + (url.searchParams.get("lang") === "en" ? "?lang=en" : "?lang=ja");
  return new Response(null, {
    status: 303,
    headers: { ...noCache, Location: location, "Set-Cookie": await createDownloadSession(credentials, now) },
  });
}

async function respondToDownload(request, env, now, artifact, apkPath, apkObjectKey) {
  const publicDownload = env.KABURIO_DOWNLOAD_ENABLED === "public";
  const url = new URL(request.url);
  if ((!publicDownload && env.KABURIO_DOWNLOAD_ENABLED !== "1") || url.pathname !== apkPath) {
    return new Response(null, { status: 404, headers: noCache });
  }
  const head = request.method === "HEAD";
  const signIn = publicDownload && request.method === "POST";
  if (!head && request.method !== "GET" && !signIn) {
    const allow = publicDownload ? "GET, HEAD, POST" : "GET, HEAD";
    return new Response(null, { status: 405, headers: { ...noCache, Allow: allow } });
  }

  try {
    if (publicDownload) {
      const access = await requireDownloadPassword(request, url, env, now, signIn);
      if (access) return access;
    }

    const { bytes, filename } = artifact;
    const range = parseRange(head ? null : request.headers.get("Range"), bytes);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: { ...noCache, "Accept-Ranges": "bytes", "Content-Range": `bytes */${bytes}` },
      });
    }
    const reservation = await reserveDownload(env.KABURIO_QUOTA, now, publicDownload);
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
