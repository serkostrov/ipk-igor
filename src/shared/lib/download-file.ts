/**
 * Trigger a browser "Save As" with an explicit display name.
 *
 * Use a same-origin `blob:` (or `data:`) URL — cross-origin hrefs ignore
 * `a.download`, and Supabase signed URLs with `?download=` percent-encode
 * non-ASCII names into the saved filename.
 */
export function downloadBlobAsFile(blob: Blob, fileName: string): void {
  const name = fileName.trim() || "file";
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Defer revoke so the browser can start reading the object URL.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

/** Download raw bytes under the given display name (Unicode-safe). */
export function downloadBytesAsFile(
  bytes: Uint8Array,
  fileName: string,
  mimeType = "application/octet-stream",
): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  downloadBlobAsFile(new Blob([copy], { type: mimeType }), fileName);
}
