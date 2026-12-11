import DOMPurify from "dompurify";

const RICH_TEXT_TAG_RE = /<\/?(?:p|br|strong|b|em|i|ul|ol|li)\b/i;

const ALLOWED_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "ul",
  "ol",
  "li",
] as const;

/** True when the string already carries our rich-text markup. */
export function isRichTextHtml(value: string): boolean {
  return RICH_TEXT_TAG_RE.test(value);
}

/** Escape plain text for safe HTML embedding. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Convert legacy plain text into editor HTML.
 * Blank lines become separate paragraphs; single newlines become soft breaks.
 */
export function plainTextToRichHtml(value: string): string {
  const normalized = value.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.trim()) return "<p></p>";

  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((paragraph) => {
      const html = escapeHtml(paragraph).replaceAll("\n", "<br>");
      return `<p>${html || "<br>"}</p>`;
    })
    .join("");
}

/** Strip tags and decode entities to plain text (for previews, mentions, empty checks). */
export function richTextToPlainText(value: string): string {
  if (!value) return "";
  if (!isRichTextHtml(value)) return value;

  if (typeof document === "undefined") {
    return value
      .replaceAll(/<br\s*\/?>/gi, "\n")
      .replaceAll(/<\/p>/gi, "\n")
      .replaceAll(/<\/li>/gi, "\n")
      .replaceAll(/<[^>]+>/g, "")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim();
  }

  const root = document.createElement("div");
  root.innerHTML = sanitizeRichTextHtml(value);
  return (root.innerText || root.textContent || "")
    .replaceAll(/\u00a0/g, " ")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

/** Empty editor output (`<p></p>`, whitespace-only, etc.). */
export function isEmptyRichText(value: string | null | undefined): boolean {
  if (value == null) return true;
  return richTextToPlainText(value).trim().length === 0;
}

/** Normalize stored value for TipTap: plain → HTML, already HTML → sanitized. */
export function normalizeRichTextValue(
  value: string | null | undefined,
): string {
  if (value == null || value === "") return "";
  if (!isRichTextHtml(value)) return plainTextToRichHtml(value);
  return sanitizeRichTextHtml(value);
}

/** Persist empty drafts as `""`, otherwise sanitized HTML. */
export function serializeRichTextValue(
  value: string | null | undefined,
): string {
  if (isEmptyRichText(value)) return "";
  const raw = value ?? "";
  if (!isRichTextHtml(raw)) return plainTextToRichHtml(raw);
  return sanitizeRichTextHtml(raw);
}

/** Allow only the formatting tags the editor can produce. */
export function sanitizeRichTextHtml(value: string): string {
  if (!value) return "";
  return DOMPurify.sanitize(value, {
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: [],
    KEEP_CONTENT: true,
  });
}

/** Shared prose classes for editor surface and read-only render. */
export const RICH_TEXT_PROSE_CLASS =
  "rich-text-prose text-sm leading-relaxed break-words " +
  // First-line indent («красная строка») for each paragraph; wrap lines stay flush.
  "[&_p]:my-0 [&_p]:indent-[1.5em] " +
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 " +
  "[&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_li]:my-0.5 [&_li>p]:my-0 [&_li>p]:indent-0 " +
  "[&_strong]:font-semibold [&_b]:font-semibold";
