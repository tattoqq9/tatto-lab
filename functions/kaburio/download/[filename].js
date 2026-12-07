// Pages bundles this JSON import without Node's import attribute.
import candidate from "../../../src/data/kaburio-apk-preview.json";
import { createKaburioDownload } from "../../../server/download-handler.mjs";

const { handleDownload } = createKaburioDownload(candidate);

export function onRequest({ request, env }) {
  return handleDownload(request, env);
}
