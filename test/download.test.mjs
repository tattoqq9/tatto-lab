import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { createKaburioDownload } from "../server/download-handler.mjs";
import { chromeDownloadNotice, handleDownload as monitorDownload, APK_PATH } from "../server/kaburio-download.mjs";
import { checkWebsite } from "../scripts/monitor-website.mjs";

const origin = "https://tatto-lab.pages.dev";
const now = new Date("2026-12-07T03:30:00Z");
const password = "only-used-by-local-tests";
const token = "fixture-turnstile-response";
const validChallenge = { success: true, hostname: new URL(origin).hostname, action: "kaburio_download" };
const { apkPath, apkObjectKey, handleDownload } = createKaburioDownload({
  versionCode: 8,
  artifact: { filename: "kaburio-test.apk", sha256: "fixture", bytes: 4 },
});
const url = origin + apkPath + "?lang=ja";
const credentials = createHash("sha256").update(password).digest("hex") + ":" + "a".repeat(64);
const migrationDir = new URL("../migrations/", import.meta.url);

function testDatabase(db) {
  return {
    prepare(sql) {
      return {
        read: () => db.prepare(sql).all(),
        bind: (...params) => ({ read: () => db.prepare(sql).all(...params) }),
      };
    },
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const rows = statements.map((statement) => ({ results: statement.read() }));
        db.exec("COMMIT");
        return rows;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const migration of readdirSync(migrationDir).filter((file) => file.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(migration, migrationDir), "utf8"));
  }
  const reads = [];
  const log = t.mock.method(console, "log", () => {});
  const challengeFetch = t.mock.method(globalThis, "fetch", async () => Response.json(validChallenge));
  const env = {
    KABURIO_DOWNLOAD_ENABLED: "public",
    KABURIO_DOWNLOAD_AUTH: credentials,
    KABURIO_TURNSTILE_SITE_KEY: "fixture-site-key",
    KABURIO_TURNSTILE_SECRET_KEY: "fixture-secret-key",
    KABURIO_QUOTA: testDatabase(db),
    KABURIO_APKS: {
      head(key) { reads.push(key); return { size: 4 }; },
      get(key) { reads.push(key); return { size: 4, body: Uint8Array.of(80, 75, 3, 4) }; },
    },
  };
  const request = (init, target = url, time = now, client = "192.0.2.1") => {
    const headers = new Headers(init?.headers);
    if (client) headers.set("CF-Connecting-IP", client);
    return handleDownload(new Request(target, { ...init, headers }), env, time);
  };
  const login = (value = password, from = origin, challenge = token, options = {}) => request({
    method: "POST", headers: { ...options.headers, Origin: from },
    body: new URLSearchParams({ password: value, "cf-turnstile-response": challenge }),
  }, options.url, options.time, options.client);
  const enable = (value) => db.prepare("UPDATE kaburio_turnstile_download_control SET enabled=? WHERE id=1").run(value);
  return { db, reads, env, request, login, enable, challengeFetch, log };
}

async function signIn(fx) {
  const signed = await fx.login();
  assert.equal(signed.status, 303);
  const cookie = signed.headers.get("Set-Cookie");
  assert.match(cookie, /Secure; HttpOnly; SameSite=Strict/);
  return cookie.split(";")[0];
}

test("both languages show the password form without exposing the APK", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  for (const lang of ["ja", "en"]) {
    const response = await fx.request(undefined, origin + apkPath + "?lang=" + lang);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Language"), lang);
    assert.equal(response.headers.get("Referrer-Policy"), "same-origin");
    assert.match(response.headers.get("Content-Security-Policy"), /script-src https:\/\/challenges\.cloudflare\.com; frame-src https:\/\/challenges\.cloudflare\.com/);
    assert.equal(response.headers.get("Content-Disposition"), null);
    const html = await response.text();
    assert.match(html, /type="password"/);
    assert.match(html, /class="cf-turnstile"[^>]+data-action="kaburio_download"/);
    assert(html.includes('data-language="' + lang + '"'));
    assert(!html.includes(fx.env.KABURIO_TURNSTILE_SECRET_KEY));
  }
  assert.deepEqual(fx.reads, []);
});

test("authentication rejects wrong passwords and requests from other origins", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  for (const response of [
    await fx.login("wrong"),
    await fx.login(password, "https://example.com"),
    await fx.login(password, origin, ""),
    await fx.login(password, origin, "x".repeat(2049)),
    await fx.login(password, origin, "+".repeat(3000)),
  ]) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Set-Cookie"), null);
  }
  assert.equal(fx.challengeFetch.mock.callCount(), 0);
  fx.env.KABURIO_DOWNLOAD_AUTH = undefined;
  assert.equal((await fx.login()).status, 503);
  assert.deepEqual(fx.reads, []);
});

test("Siteverify failure, duplicate, wrong host/action and outage cannot issue a session", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const cases = [
    [401, () => Response.json({ success: false, "error-codes": ["invalid-input-response"] })],
    [401, () => Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] })],
    [401, () => Response.json({ ...validChallenge, hostname: "old.tatto-lab.pages.dev" })],
    [401, () => Response.json({ ...validChallenge, action: "another_action" })],
    [503, () => Response.json({ success: false, "error-codes": ["internal-error"] })],
    [503, () => Response.json({ success: false, "error-codes": ["invalid-input-secret"] })],
    [503, () => new Response(null, { status: 502 })],
    [503, () => new Response("not JSON")],
    [503, () => { throw new Error("provider timeout"); }],
  ];
  for (const [index, [status, fake]] of cases.entries()) {
    fx.challengeFetch.mock.mockImplementation(fake);
    const response = await fx.login(password, origin, token, { client: "192.0.2." + (index + 2) });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Set-Cookie"), null);
  }
  assert.equal(fx.challengeFetch.mock.callCount(), cases.length);
  assert.deepEqual(fx.reads, []);
  assert.equal(fx.db.prepare("SELECT count(*) AS count FROM kaburio_download_quota").get().count, 0);
});

test("only the canonical host and production keys can authenticate", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  assert.equal((await fx.request(undefined, "https://old.tatto-lab.pages.dev" + apkPath)).status, 404);
  assert.equal((await fx.request(undefined, "http://tatto-lab.pages.dev" + apkPath)).status, 404);
  fx.env.KABURIO_TURNSTILE_SECRET_KEY = undefined;
  assert.equal((await fx.request()).status, 503);
  fx.env.KABURIO_TURNSTILE_SECRET_KEY = "fixture-secret-key";
  fx.env.KABURIO_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  assert.equal((await fx.login()).status, 503);
  assert.equal(fx.challengeFetch.mock.callCount(), 0);
  assert.deepEqual(fx.reads, []);
});

test("download stop starts disabled, including in both languages, and is isolated from prior deployments", async (t) => {
  const fx = fixture(t);
  for (const lang of ["ja", "en"]) {
    const response = await fx.request(undefined, origin + apkPath + "?lang=" + lang);
    assert.equal(response.status, 503);
    const body = await response.text();
    assert(body.includes(lang === "en" ? "APK downloads are paused" : "APKの配布を一時停止しています"));
    assert(!body.includes("challenges.cloudflare.com"));
  }
  for (const table of ["kaburio_download_control", "kaburio_password_download_control"]) {
    assert.equal(fx.db.prepare("SELECT enabled FROM " + table + " WHERE id=1").get().enabled, 0);
  }
  assert.equal(fx.challengeFetch.mock.callCount(), 0);
  assert.deepEqual(fx.reads, []);
});

test("approved sessions can download and stop remains effective for them", async (t) => {
  const fx = fixture(t);
  assert.equal((await fx.login()).status, 503);
  fx.enable(1);
  const cookie = await signIn(fx);
  const [endpoint, verification] = fx.challengeFetch.mock.calls[0].arguments;
  assert.equal(endpoint, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.deepEqual([...verification.body.keys()], ["secret", "response"]);
  assert.equal(verification.body.get("response"), token);
  assert.equal(verification.body.get("secret"), fx.env.KABURIO_TURNSTILE_SECRET_KEY);
  assert(verification.signal instanceof AbortSignal);
  assert.equal(verification.redirect, "error");
  assert.deepEqual(JSON.parse(fx.log.mock.calls[0].arguments[0]), {
    service: "kaburio-download", event: "auth_accepted", status: 303,
  });
  const oldPayload = (now.getTime() + 900_000) + "." + "f".repeat(32);
  const oldSignature = createHmac("sha256", Buffer.from("a".repeat(64), "hex")).update(oldPayload).digest("hex");
  for (const name of ["__Secure-kaburio-download", "__Secure-kaburio-download-v2"]) {
    const legacy = await fx.request({ headers: { Cookie: name + "=" + oldPayload + "." + oldSignature } });
    assert.equal(legacy.headers.get("Content-Disposition"), null);
  }
  const expired = await fx.request({ headers: { Cookie: cookie } }, url, new Date(now.getTime() + 901_000));
  assert.equal(expired.headers.get("Content-Disposition"), null);
  const download = await fx.request({ headers: { Cookie: cookie, Range: "bytes=0-3" } });
  assert.equal(download.status, 206);
  assert.equal(download.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), Uint8Array.of(80, 75, 3, 4));
  fx.enable(0);
  assert.equal((await fx.request({ headers: { Cookie: cookie } })).status, 503);
  assert.equal((await fx.login()).status, 503);
  assert.equal(fx.challengeFetch.mock.callCount(), 1);
  assert.deepEqual(fx.reads, [apkObjectKey]);
});

test("changing the verification password and signing key retires existing credentials", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const cookie = await signIn(fx);
  const newPassword = "replacement-local-fixture-password";
  fx.env.KABURIO_DOWNLOAD_AUTH = createHash("sha256").update(newPassword).digest("hex") + ":" + "b".repeat(64);
  const retired = await fx.request({ headers: { Cookie: cookie } });
  assert.equal(retired.status, 200);
  assert.equal(retired.headers.get("Content-Disposition"), null);
  assert.equal((await fx.login()).status, 401);
  assert.equal((await fx.login(newPassword)).status, 303);
  assert.deepEqual(fx.reads, []);
});

test("login limits use the Cloudflare client network, reset, and run before Siteverify", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const network = "2001:db8:abcd:10:";
  const attempts = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    fx.login("wrong", origin, token, {
      client: network + ":" + (index + 1),
      headers: { "X-Forwarded-For": "192.0.2." + (index + 2) },
    })));
  assert.equal(attempts.filter((response) => response.status === 401).length, 5);
  assert.equal(attempts.filter((response) => response.status === 429).length, 1);
  const blocked = await fx.login(password, origin, token, {
    client: network + ":99", url: origin + apkPath + "?lang=en",
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "300");
  assert.match(await blocked.text(), /Too many requests from this connection/);
  assert.equal((await fx.login(password, origin, token, { client: null })).status, 503);
  assert.equal(fx.challengeFetch.mock.callCount(), 0);
  const row = fx.db.prepare("SELECT client_tag, hits FROM kaburio_download_rate_windows").get();
  assert.match(row.client_tag, /^[a-f0-9]{64}$/);
  assert.equal(row.hits, 5);
  assert.equal((await fx.login(password, origin, token, { client: "2001:db8:abcd:11::1" })).status, 303);
  assert.equal((await fx.login(password, origin, token, {
    client: network + ":99", time: new Date(now.getTime() + 300_000),
  })).status, 303);
  assert.equal(fx.db.prepare("SELECT count(*) AS count FROM kaburio_download_rate_windows").get().count, 1);
  assert.deepEqual(fx.reads, []);
});

test("APK requests have a separate client limit and rejected requests consume no global quota", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const cookie = await signIn(fx);
  for (let index = 0; index < 20; index++) {
    const response = await fx.request(index === 0
      ? { method: "HEAD", headers: { Cookie: cookie } }
      : { headers: { Cookie: cookie, Range: "bytes=0-3" } });
    assert.equal(response.status, index === 0 ? 200 : 206);
    if (response.body) await response.body.cancel();
  }
  const blocked = await fx.request({ headers: { Cookie: cookie } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "600");
  assert.match(await blocked.text(), /この接続からのリクエストが多すぎます/);
  assert.equal(fx.reads.length, 20);
  const quota = fx.db.prepare("SELECT daily_requests, monthly_requests FROM kaburio_download_quota").get();
  assert.equal(quota.daily_requests, 20);
  assert.equal(quota.monthly_requests, 20);
  const anotherConnection = await fx.request({ method: "HEAD", headers: { Cookie: cookie } }, url, now, "192.0.2.2");
  assert.equal(anotherConnection.status, 200);
  const nextWindow = await fx.request({ method: "HEAD", headers: { Cookie: cookie } }, url, new Date(now.getTime() + 600_000));
  assert.equal(nextWindow.status, 200);
  fx.enable(0);
  assert.equal((await fx.request({ method: "HEAD", headers: { Cookie: cookie } })).status, 503);
});

test("daily and monthly limits reject an authenticated request and provide a restart time", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const cookie = await signIn(fx);
  const set = fx.db.prepare("INSERT OR REPLACE INTO kaburio_download_quota (id, utc_day, daily_requests, monthly_requests) VALUES (1, '2026-12-07', ?, ?)");
  for (const [daily, monthly, restart] of [
    [999, 999, "2026-12-08T00:00:00.000Z"],
    [1, 9999, "2027-01-01T00:00:00.000Z"],
  ]) {
    set.run(daily, monthly);
    const lastAllowed = await fx.request({ headers: { Cookie: cookie } });
    assert.equal(lastAllowed.status, 200);
    await lastAllowed.body.cancel();
    const response = await fx.request({ headers: { Cookie: cookie } });
    assert.equal(response.status, 429);
    assert(Number(response.headers.get("Retry-After")) > 0);
    assert((await response.text()).includes(restart));
    const reading = fx.db.prepare("SELECT daily_requests, monthly_requests FROM kaburio_download_quota").get();
    assert.equal(reading.daily_requests, daily + 1);
    assert.equal(reading.monthly_requests, monthly + 1);
  }
  assert.deepEqual(fx.reads, [apkObjectKey, apkObjectKey]);
});

test("the monitor detects unexpected availability and rejects binary responses without credentials", async (t) => {
  const fx = fixture(t);
  const get = (target, init) => {
    const path = new URL(target).pathname;
    if (path === APK_PATH) return monitorDownload(new Request(target, init), fx.env, now);
    const lang = path.startsWith("/en/") ? "en" : "ja";
    return new Response(chromeDownloadNotice[lang] + APK_PATH + "?lang=" + lang);
  };
  await checkWebsite("paused", get);
  await assert.rejects(checkWebsite("protected", get), /authentication page unavailable/);
  fx.enable(1);
  await checkWebsite("protected", get);
  await assert.rejects(checkWebsite("paused", get), /download unexpectedly open/);
  const unexpectedFile = (target, init) => new URL(target).pathname === APK_PATH
    ? new Response(Uint8Array.of(80, 75), {
      status: 206,
      headers: { "Content-Type": "application/vnd.android.package-archive" },
    })
    : get(target, init);
  await assert.rejects(checkWebsite("protected", unexpectedFile), /download response without credentials/);
  assert.equal(fx.challengeFetch.mock.callCount(), 0);
  assert.deepEqual(fx.reads, []);
});
