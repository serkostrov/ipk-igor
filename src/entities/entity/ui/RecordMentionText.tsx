import { useMemo } from "react";
import { cn } from "@/shared/lib/cn";
import { recordLocation, toPath } from "@/shared/lib/navigation";
import {
  listMentionableUsers,
  splitRecordMentionSegments,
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

/** Renders note text with `@имя` mentions and clickable URLs. */
export function RecordMentionText({
  text,
  entities,
  mentions,
  className,
}: RecordMentionTextProps) {
  const users = useMemo(() => listMentionableUsers(entities), [entities]);
  const segments = useMemo(
    () => splitRecordMentionSegments(text, users, mentions),
    [text, users, mentions],
  );

  return (
    <p className={cn("whitespace-pre-wrap", className)}>
      {segments.map((segment, index) => {
        if (segment.kind === "mention") {
          const key = `${segment.userId}-${index}`;
          return segment.explicit ? (
            <a
              key={key}
              href={toPath(
                recordLocation(SYSTEM_USERS_ENTITY_ID, segment.userId),
              )}
              className={cn(
                MENTION_CLASS,
                "underline-offset-2 hover:underline",
              )}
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
              key={`l-${index}`}
              href={segment.href}
              target="_blank"
              rel="noopener noreferrer"
              className={NOTE_LINK_CLASS}
            >
              {segment.value}
            </a>
          );
        }
        return <span key={`t-${index}`}>{segment.value}</span>;
      })}
    </p>
  );
}
