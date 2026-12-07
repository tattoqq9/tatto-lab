import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { createKaburioDownload } from "../server/download-handler.mjs";

const origin = "https://tatto-lab.pages.dev";
const now = new Date("2026-12-07T03:30:00Z");
const password = "only-used-by-local-tests";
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
  const env = {
    KABURIO_DOWNLOAD_ENABLED: "public",
    KABURIO_DOWNLOAD_AUTH: credentials,
    KABURIO_QUOTA: testDatabase(db),
    KABURIO_APKS: {
      head(key) { reads.push(key); return { size: 4 }; },
      get(key) { reads.push(key); return { size: 4, body: Uint8Array.of(80, 75, 3, 4) }; },
    },
  };
  const request = (init, target = url, time = now) => handleDownload(new Request(target, init), env, time);
  const login = (value = password, from = origin) => request({
    method: "POST", headers: { Origin: from }, body: new URLSearchParams({ password: value }),
  });
  const enable = (value) => db.prepare("UPDATE kaburio_password_download_control SET enabled=? WHERE id=1").run(value);
  return { db, reads, env, request, login, enable };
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
    assert.equal(response.headers.get("Content-Disposition"), null);
    assert.match(await response.text(), /type="password"/);
  }
  assert.deepEqual(fx.reads, []);
});

test("authentication rejects wrong passwords and requests from other origins", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  for (const response of [await fx.login("wrong"), await fx.login(password, "https://example.com")]) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Set-Cookie"), null);
  }
  fx.env.KABURIO_DOWNLOAD_AUTH = undefined;
  assert.equal((await fx.login()).status, 503);
  assert.deepEqual(fx.reads, []);
});

test("approved sessions can download and stop remains effective for them", async (t) => {
  const fx = fixture(t);
  assert.equal((await fx.login()).status, 503);
  fx.enable(1);
  const cookie = await signIn(fx);
  const expired = await fx.request({ headers: { Cookie: cookie } }, url, new Date(now.getTime() + 901_000));
  assert.equal(expired.headers.get("Content-Disposition"), null);
  const download = await fx.request({ headers: { Cookie: cookie, Range: "bytes=0-3" } });
  assert.equal(download.status, 206);
  assert.equal(download.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), Uint8Array.of(80, 75, 3, 4));
  fx.enable(0);
  assert.equal((await fx.request({ headers: { Cookie: cookie } })).status, 503);
  assert.equal((await fx.login()).status, 503);
  assert.deepEqual(fx.reads, [apkObjectKey]);
});

test("daily and monthly limits reject an authenticated request and provide a restart time", async (t) => {
  const fx = fixture(t);
  fx.enable(1);
  const cookie = await signIn(fx);
  const set = fx.db.prepare("INSERT OR REPLACE INTO kaburio_download_quota (id, utc_day, daily_requests, monthly_requests) VALUES (1, '2026-12-07', ?, ?)");
  for (const [daily, monthly, restart] of [
    [1000, 1000, "2026-12-08T00:00:00.000Z"],
    [1, 10000, "2027-01-01T00:00:00.000Z"],
  ]) {
    set.run(daily, monthly);
    const response = await fx.request({ headers: { Cookie: cookie } });
    assert.equal(response.status, 429);
    assert(Number(response.headers.get("Retry-After")) > 0);
    assert((await response.text()).includes(restart));
    const reading = fx.db.prepare("SELECT daily_requests, monthly_requests FROM kaburio_download_quota").get();
    assert.equal(reading.daily_requests, daily);
    assert.equal(reading.monthly_requests, monthly);
  }
  assert.deepEqual(fx.reads, []);
});
