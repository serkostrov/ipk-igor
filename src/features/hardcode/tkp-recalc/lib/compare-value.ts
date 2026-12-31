import { richTextToPlainText } from "@/shared/lib/rich-text";

/** Plain text for protocol compare cells; empty values show as a dash. */
export function tkpRecalcCompareValue(value: string): string {
  const text = richTextToPlainText(value).trim();
  return text || "—";
}
