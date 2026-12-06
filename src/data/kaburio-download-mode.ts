export const previewDownloadPage = process.env.KABURIO_LOCAL_DOWNLOAD_PREVIEW === "1";
export const publicDownloadPage = process.env.KABURIO_PUBLIC_DOWNLOAD_PAGE === "1";

if (previewDownloadPage && publicDownloadPage) {
  throw new Error("Select either the private KABURIO preview or the public download page.");
}

export const downloadPageEnabled = previewDownloadPage || publicDownloadPage;
