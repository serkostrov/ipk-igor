import type { Entity, EntityTabRecordMention } from "../model/types";
import {
  getSystemUsersEntity,
  getSystemUserName,
} from "../model/system-entities";
import { getEntityValueContext } from "../model/field-value";

export type MentionableUser = {
  /** Users-entity record id. */
  id: string;
  authUserId: string | null;
  name: string;
};

/** Users available for `@имя` mentions, sorted by name length (longest first). */
export function listMentionableUsers(
  entities: readonly Entity[],
): MentionableUser[] {
  const users = getSystemUsersEntity(entities);
  if (!users) return [];
  return getEntityValueContext(entities)
    .getRecords(users.id)
    .map((record) => {
      const name = getSystemUserName(entities, record.id)?.trim() ?? "";
      if (!name || name === "Без названия") return null;
      return {
        id: record.id,
        authUserId: record.authUserId,
        name,
      } satisfies MentionableUser;
    })
    .filter((item): item is MentionableUser => item != null)
    .sort(
      (a, b) =>
        b.name.length - a.name.length || a.name.localeCompare(b.name, "ru"),
    );
}

function normalizeForMatch(value: string) {
  return value.trim().toLocaleLowerCase("ru");
}

/** Filter users for the `@query` autocomplete. */
export function filterMentionableUsers(
  users: readonly MentionableUser[],
  query: string,
): MentionableUser[] {
  const q = normalizeForMatch(query);
  if (!q)
    return users.slice().sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return users
    .filter((user) => normalizeForMatch(user.name).includes(q))
    .sort((a, b) => {
      const aName = normalizeForMatch(a.name);
      const bName = normalizeForMatch(b.name);
      const aStarts = aName.startsWith(q) ? 0 : 1;
      const bStarts = bName.startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name, "ru");
    });
}

/**
 * Detect `@…` being typed at `caret` in `text`.
 * Returns the query after `@` and the absolute start index of `@`.
 */
export function findActiveMentionQuery(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, Math.max(0, caret));
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0) {
    const prev = before[at - 1]!;
    if (!/\s/.test(prev) && prev !== "(" && prev !== "[" && prev !== "«") {
      return null;
    }
  }
  const query = before.slice(at + 1);
  // Mentions are a single line; stop if user already pressed Enter.
  if (query.includes("\n")) return null;
  // Allow spaces inside the query while picking a full name.
  if (query.length > 80) return null;
  return { start: at, query };
}

/** Insert `@Name ` replacing the active `@query` span. */
export function applyMentionInsertion(
  text: string,
  caret: number,
  mentionStart: number,
  userName: string,
): { text: string; caret: number } {
  const before = text.slice(0, mentionStart);
  const after = text.slice(caret);
  const inserted = `@${userName}`;
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const chunk = needsSpace ? `${inserted} ` : inserted;
  return {
    text: `${before}${chunk}${after}`,
    caret: before.length + chunk.length,
  };
}

/**
 * Resolve `@Name` spans against known users (longest names first).
 * Returns unique user ids in mention order.
 */
export function extractMentionedUserIds(
  text: string,
  users: readonly MentionableUser[],
  mentions?: readonly EntityTabRecordMention[],
): string[] {
  if (mentions?.length) {
    return Array.from(
      new Set(
        splitRecordMentionSegments(text, users, mentions).flatMap((segment) =>
          segment.kind === "mention" ? [segment.userId] : [],
        ),
      ),
    );
  }
  if (!text.includes("@") || users.length === 0) return [];
  const lower = text.toLocaleLowerCase("ru");
  const found: string[] = [];
  const seen = new Set<string>();
  // Walk every `@` and try to match the longest known name.
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "@") continue;
    if (i > 0) {
      const prev = text[i - 1]!;
      if (!/\s/.test(prev) && prev !== "(" && prev !== "[" && prev !== "«") {
        continue;
      }
    }
    const restLower = lower.slice(i + 1);
    for (const user of users) {
      const needle = normalizeForMatch(user.name);
      if (!needle || !restLower.startsWith(needle)) continue;
      const end = i + 1 + user.name.length;
      const next = text[end];
      if (next != null && !/\s|[.,;:!?)\]»]/.test(next)) continue;
      if (!seen.has(user.id)) {
        seen.add(user.id);
        found.push(user.id);
      }
      break;
    }
  }
  return found;
}

/** Newly mentioned users compared to previous text. */
export function extractNewMentionedUserIds(
  previousText: string,
  nextText: string,
  users: readonly MentionableUser[],
  previousMentions?: readonly EntityTabRecordMention[],
  nextMentions?: readonly EntityTabRecordMention[],
): string[] {
  const prev = new Set(
    extractMentionedUserIds(previousText, users, previousMentions),
  );
  return extractMentionedUserIds(nextText, users, nextMentions).filter(
    (id) => !prev.has(id),
  );
}

/** Keep mentions whose text is outside a change made in the textarea. */
export function rebaseRecordMentions(
  previous: string,
  next: string,
  mentions: readonly EntityTabRecordMention[],
): EntityTabRecordMention[] {
  if (!mentions.length) return [];
  const oldChars = Array.from(previous);
  const newChars = Array.from(next);
  const shortest = Math.min(oldChars.length, newChars.length);
  let prefix = 0;
  while (prefix < shortest && oldChars[prefix] === newChars[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    oldChars[oldChars.length - suffix - 1] ===
      newChars[newChars.length - suffix - 1]
  )
    suffix++;
  const shift = newChars.length - oldChars.length;
  return mentions.flatMap((mention) => {
    if (mention.end <= prefix) return [mention];
    if (mention.start < oldChars.length - suffix) return [];
    return [
      { ...mention, start: mention.start + shift, end: mention.end + shift },
    ];
  });
}

export type RecordMentionSegment =
  | { kind: "text"; value: string }
  | { kind: "mention"; value: string; userId: string; explicit?: true }
  | { kind: "link"; value: string; href: string };

const NOTE_URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const NOTE_URL_TRAIL_PUNCT_RE = /[.,;:!?)\]»]+$/;

/** Split plain text into text + auto-detected URL segments. */
export function splitRecordTextLinkSegments(
  text: string,
): Array<Extract<RecordMentionSegment, { kind: "text" | "link" }>> {
  if (!text) return [];
  const segments: Array<
    Extract<RecordMentionSegment, { kind: "text" | "link" }>
  > = [];
  let cursor = 0;
  NOTE_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NOTE_URL_RE.exec(text)) != null) {
    const raw = match[0] ?? "";
    const start = match.index;
    const trail = NOTE_URL_TRAIL_PUNCT_RE.exec(raw)?.[0] ?? "";
    const url = trail ? raw.slice(0, -trail.length) : raw;
    if (!url) continue;
    if (start > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, start) });
    }
    segments.push({
      kind: "link",
      value: url,
      href: /^https?:\/\//i.test(url) ? url : `https://${url}`,
    });
    cursor = start + url.length;
    NOTE_URL_RE.lastIndex = cursor;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }
  return segments.length > 0 ? segments : [{ kind: "text", value: text }];
}

/** Split note text into plain + mention + auto-link segments for rendering. */
export function splitRecordMentionSegments(
  text: string,
  users: readonly MentionableUser[],
  mentions: readonly EntityTabRecordMention[] = [],
): RecordMentionSegment[] {
  if (!text) return [];

  const withMentions: RecordMentionSegment[] = [];
  const positions = new Map<number, { end: number; userId: string }>();
  if (mentions.length) {
    const offsets = [0];
    for (const character of text)
      offsets.push(offsets[offsets.length - 1]! + character.length);
    for (const mention of mentions) {
      const start = offsets[mention.start];
      const end = offsets[mention.end];
      if (
        start != null &&
        end != null &&
        end > start + 1 &&
        text[start] === "@"
      ) {
        positions.set(start, { end, userId: mention.userId });
      }
    }
  }
  if (!text.includes("@") || (users.length === 0 && positions.size === 0)) {
    withMentions.push({ kind: "text", value: text });
  } else {
    let cursor = 0;
    const lower = text.toLocaleLowerCase("ru");

    for (let i = 0; i < text.length; i++) {
      if (text[i] !== "@") continue;
      const explicit = positions.get(i);
      if (explicit) {
        if (i > cursor)
          withMentions.push({ kind: "text", value: text.slice(cursor, i) });
        withMentions.push({
          kind: "mention",
          value: text.slice(i, explicit.end),
          userId: explicit.userId,
          explicit: true,
        });
        cursor = explicit.end;
        i = explicit.end - 1;
        continue;
      }
      if (i > 0) {
        const prev = text[i - 1]!;
        if (!/\s/.test(prev) && prev !== "(" && prev !== "[" && prev !== "«") {
          continue;
        }
      }
      const restLower = lower.slice(i + 1);
      let matched: MentionableUser | null = null;
      for (const user of users) {
        const needle = normalizeForMatch(user.name);
        if (!needle || !restLower.startsWith(needle)) continue;
        const end = i + 1 + user.name.length;
        const next = text[end];
        if (next != null && !/\s|[.,;:!?)\]»]/.test(next)) continue;
        matched = user;
        break;
      }
      if (!matched) continue;
      if (i > cursor) {
        withMentions.push({ kind: "text", value: text.slice(cursor, i) });
      }
      const end = i + 1 + matched.name.length;
      withMentions.push({
        kind: "mention",
        value: text.slice(i, end),
        userId: matched.id,
      });
      cursor = end;
      i = end - 1;
    }

    if (cursor < text.length) {
      withMentions.push({ kind: "text", value: text.slice(cursor) });
    }
  }

  const segments: RecordMentionSegment[] = [];
  for (const segment of withMentions) {
    if (segment.kind !== "text") {
      segments.push(segment);
      continue;
    }
    segments.push(...splitRecordTextLinkSegments(segment.value));
  }
  return segments.length > 0 ? segments : [{ kind: "text", value: text }];
}
