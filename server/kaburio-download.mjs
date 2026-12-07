import candidate from "../src/data/kaburio-apk-preview.json" with { type: "json" };
import { createKaburioDownload } from "./download-handler.mjs";
export { chromeDownloadNotice } from "./download-handler.mjs";

export const {
  apkPath: APK_PATH,
  apkObjectKey: APK_OBJECT_KEY,
  handleDownload,
} = createKaburioDownload(candidate);
