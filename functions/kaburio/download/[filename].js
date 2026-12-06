import { handleDownload } from "../../../server/kaburio-download.mjs";

export function onRequest({ request, env }) {
  return handleDownload(request, env);
}
