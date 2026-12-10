import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";
import {
  isEmptyRichText,
  isRichTextHtml,
  normalizeRichTextValue,
  RICH_TEXT_PROSE_CLASS,
} from "@/shared/lib/rich-text";

type RichTextContentProps = {
  value: string;
  className?: string;
  /** Fallback when value is empty. Default: render nothing. */
  empty?: ReactNode;
};

/**
 * Read-only rich text. Plain legacy strings keep line breaks;
 * HTML from the editor is sanitized and rendered as formatted content.
 */
export function RichTextContent({
  value,
  className,
  empty = null,
}: RichTextContentProps) {
  if (isEmptyRichText(value)) {
    return empty ? <>{empty}</> : null;
  }

  if (!isRichTextHtml(value)) {
    return (
      <div
        className={cn(RICH_TEXT_PROSE_CLASS, "whitespace-pre-wrap", className)}
      >
        {value}
      </div>
    );
  }

  return (
    <div
      className={cn(RICH_TEXT_PROSE_CLASS, className)}
      dangerouslySetInnerHTML={{ __html: normalizeRichTextValue(value) }}
    />
  );
}
