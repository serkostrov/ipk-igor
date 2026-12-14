import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "a",
  "b",
  "br",
  "blockquote",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

let hooked = false;

function ensureLinkHook() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName !== "A") return;
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  });
}

/** Mail HTML is untrusted. Keep formatting, drop scripts and forms. */
export function sanitizeMailHtml(value: string): string {
  if (!value || typeof window === "undefined") return "";
  ensureLinkHook();
  return DOMPurify.sanitize(value, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ["href", "src", "alt", "title", "target", "rel"],
    ALLOW_DATA_ATTR: false,
  });
}
