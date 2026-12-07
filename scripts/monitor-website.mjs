import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { chromeDownloadNotice, downloadOrigin } from "../server/download-handler.mjs";
import { APK_PATH } from "../server/kaburio-download.mjs";

const pages = [
  { lang: "ja", page: "/kaburio/", pauseNotice: "APKの配布を一時停止しています" },
  { lang: "en", page: "/en/kaburio/", pauseNotice: "APK downloads are paused" },
];

export async function checkWebsite(expected = "paused", get = fetch) {
  assert(["paused", "protected"].includes(expected), "Expected state must be paused or protected");
  const request = (path, download) => get(downloadOrigin + path, {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: download ? { "Cache-Control": "no-cache", Range: "bytes=0-3" } : { "Cache-Control": "no-cache" },
  });

  for (const { lang, page, pauseNotice } of pages) {
    const apkLink = APK_PATH + "?lang=" + lang;
    const landing = await request(page, false);
    assert.equal(landing.status, 200, lang + " landing response");
    const landingHtml = await landing.text();
    assert(landingHtml.includes(chromeDownloadNotice[lang]), lang + " Chrome notice missing");
    assert(landingHtml.includes(apkLink), lang + " download link missing");

    const download = await request(apkLink, true);
    const contentType = download.headers.get("Content-Type") ?? "";
    const attachment = download.headers.has("Content-Disposition");
    if (attachment || !contentType.startsWith("text/html")) {
      await download.body?.cancel();
      throw new Error(lang + " unexpected download response without credentials, HTTP " + download.status);
    }
    const body = await download.text();
    assert.match(download.headers.get("Cache-Control") ?? "", /\bno-store\b/i);
    assert.equal(download.headers.get("Content-Language"), lang);
    assert(!download.headers.has("Set-Cookie"), lang + " unauthenticated download set a cookie");
    if (expected === "paused") {
      assert.equal(download.status, 503, lang + " download unexpectedly open");
      assert(body.includes(pauseNotice), lang + " pause notice missing");
      assert(!body.includes("class=\"cf-turnstile\""), lang + " paused page loaded Turnstile");
    } else {
      assert.equal(download.status, 200, lang + " authentication page unavailable");
      assert(body.includes('type="password"'), lang + " password field missing");
      assert(body.includes('class="cf-turnstile"') && body.includes('data-action="kaburio_download"'), lang + " challenge missing");
    }
    console.log(lang + " landing and " + expected + " download status verified");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkWebsite(process.argv[2]);
}
