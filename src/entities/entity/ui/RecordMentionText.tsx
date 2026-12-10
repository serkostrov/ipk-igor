import { useMemo, type ReactNode } from "react";
import { cn } from "@/shared/lib/cn";
import { recordLocation, toPath } from "@/shared/lib/navigation";
import {
  isRichTextHtml,
  normalizeRichTextValue,
  RICH_TEXT_PROSE_CLASS,
} from "@/shared/lib/rich-text";
import {
  listMentionableUsers,
  splitRecordMentionSegments,
  type MentionableUser,
  type RecordMentionSegment,
} from "../lib/record-mentions";
import { SYSTEM_USERS_ENTITY_ID } from "../model/system-entities";
import type { Entity, EntityTabRecordMention } from "../model/types";

type RecordMentionTextProps = {
  text: string;
  entities: readonly Entity[];
  mentions?: readonly EntityTabRecordMention[];
  className?: string;
};

const NOTE_LINK_CLASS =
  "break-all font-medium text-primary underline-offset-2 hover:underline";
const MENTION_CLASS =
  "rounded-sm bg-primary/10 px-0.5 font-medium text-primary";

const BLOCK_TAGS = new Set(["P", "UL", "OL", "LI"]);
const INLINE_TAGS = new Set(["STRONG", "B", "EM", "I", "BR"]);

function renderSegments(
  segments: readonly RecordMentionSegment[],
  keyPrefix: string,
): ReactNode[] {
  return segments.map((segment, index) => {
    const key = `${keyPrefix}-${index}`;
    if (segment.kind === "mention") {
      return segment.explicit ? (
        <a
          key={key}
          href={toPath(recordLocation(SYSTEM_USERS_ENTITY_ID, segment.userId))}
          className={cn(MENTION_CLASS, "underline-offset-2 hover:underline")}
        >
          {segment.value}
        </a>
      ) : (
        <span key={key} className={MENTION_CLASS}>
          {segment.value}
        </span>
      );
    }
    if (segment.kind === "link") {
      return (
        <a
          key={key}
          href={segment.href}
          target="_blank"
          rel="noopener noreferrer"
          className={NOTE_LINK_CLASS}
        >
          {segment.value}
        </a>
      );
    }
    return <span key={key}>{segment.value}</span>;
  });
}

function renderTextWithMentions(
  text: string,
  users: readonly MentionableUser[],
  keyPrefix: string,
  mentions?: readonly EntityTabRecordMention[],
): ReactNode[] {
  return renderSegments(
    splitRecordMentionSegments(text, users, mentions),
    keyPrefix,
  );
}

function renderDomNode(
  node: ChildNode,
  users: readonly MentionableUser[],
  key: string,
): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    const value = node.textContent ?? "";
    if (!value) return null;
    return <>{renderTextWithMentions(value, users, key)}</>;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as HTMLElement;
  const tag = el.tagName;

  if (tag === "BR") return <br key={key} />;

  const children = Array.from(el.childNodes).map((child, index) =>
    renderDomNode(child, users, `${key}-${index}`),
  );

  if (tag === "STRONG" || tag === "B") {
    return <strong key={key}>{children}</strong>;
  }
  if (tag === "EM" || tag === "I") {
    return <em key={key}>{children}</em>;
  }
  if (tag === "P") {
    return <p key={key}>{children}</p>;
  }
  if (tag === "UL") {
    return <ul key={key}>{children}</ul>;
  }
  if (tag === "OL") {
    return <ol key={key}>{children}</ol>;
  }
  if (tag === "LI") {
    return <li key={key}>{children}</li>;
  }

  if (BLOCK_TAGS.has(tag) || INLINE_TAGS.has(tag)) {
    return <span key={key}>{children}</span>;
  }

  return <span key={key}>{children}</span>;
}

/** Renders note text with formatting, `@имя` mentions and clickable URLs. */
export function RecordMentionText({
  text,
  entities,
  mentions,
  className,
}: RecordMentionTextProps) {
  const users = useMemo(() => listMentionableUsers(entities), [entities]);
  const content = useMemo(() => {
    if (!text) return null;
    if (!isRichTextHtml(text)) {
      return (
        <p className="whitespace-pre-wrap">
          {renderTextWithMentions(text, users, "plain", mentions)}
        </p>
      );
    }

    const root = document.createElement("div");
    root.innerHTML = normalizeRichTextValue(text);
    return Array.from(root.childNodes).map((node, index) =>
      renderDomNode(node, users, `html-${index}`),
    );
  }, [text, users, mentions]);

  if (!content) return null;

  return <div className={cn(RICH_TEXT_PROSE_CLASS, className)}>{content}</div>;
}
