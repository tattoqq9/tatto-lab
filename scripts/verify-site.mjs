import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { APK_PATH, chromeDownloadNotice } from "../server/kaburio-download.mjs";

const site = fileURLToPath(new URL("../", import.meta.url));
const temp = await realpath(tmpdir());
const output = await mkdtemp(path.join(temp, "tatto-lab-release-"));
const pages = [
  { lang: "ja", file: "kaburio/index.html", permission: "この提供元のアプリを許可" },
  { lang: "en", file: "en/kaburio/index.html", permission: "Allow from this source" },
];

try {
  for (const mode of ["normal", "public", "preview"]) {
    const destination = path.join(output, mode);
    const env = {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: "1",
      KABURIO_PUBLIC_DOWNLOAD_PAGE: mode === "public" ? "1" : "0",
      KABURIO_LOCAL_DOWNLOAD_PREVIEW: mode === "preview" ? "1" : "0",
    };
    const result = spawnSync(process.execPath, [
      "node_modules/astro/bin/astro.mjs", "build", "--outDir", destination,
    ], { cwd: site, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr ?? result.stdout);
    const entries = await readdir(destination, { recursive: true });
    assert(!entries.some((entry) => /\.apk$/i.test(entry)), mode + " has a static APK");

    for (const page of pages) {
      const html = await readFile(path.join(destination, page.file), "utf8");
      assert(html.includes('<html lang="' + page.lang + '"'));
      assert.equal(html.includes("data-apk-download"), mode !== "normal");
      assert.equal(html.includes(APK_PATH + "?lang=" + page.lang), mode !== "normal");
      if (mode !== "normal") {
        assert(html.includes(chromeDownloadNotice[page.lang]));
        assert(html.includes(page.permission));
      }
    }
    console.log(mode + " build: Japanese and English verified");
  }
} finally {
  const target = await realpath(output);
  assert.equal(path.dirname(target), temp);
  assert(path.basename(target).startsWith("tatto-lab-release-"));
  await rm(target, { recursive: true, force: true });
}
