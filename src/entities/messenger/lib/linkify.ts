import { parsePath, type AppLocation } from "@/shared/lib/navigation";

const URL_RE =
  /https?:\/\/[^\s<>"')\]]+|\/e\/[A-Za-z0-9_-]+\/r\/[A-Za-z0-9_-]+(?:\/t\/[A-Za-z0-9_-]+)?/gi;

export type MessengerTextPart =
  | { type: "text"; value: string }
  | { type: "mention"; value: string }
  | {
      type: "link";
      value: string;
      href: string;
      location: AppLocation | null;
    };

function tryParseCrmPath(value: string): AppLocation | null {
  try {
    if (value.startsWith("/")) return parsePath(value);
    const url = new URL(value);
    return parsePath(url.pathname);
  } catch {
    return null;
  }
}

function normalizeMentionName(value: string) {
  return value.trim().toLocaleLowerCase("ru");
}

/** Longest names first so «Иванов Иван Иванович» wins over «Иванов». */
function sortedMentionNames(names: readonly string[]): string[] {
  return names
    .map((name) => name.trim())
    .filter(Boolean)
    .sort(
      (a, b) =>
        b.length - a.length ||
        a.localeCompare(b, "ru", { sensitivity: "base" }),
    );
}

function splitTextWithMentions(
  text: string,
  mentionNames: readonly string[],
): Array<Extract<MessengerTextPart, { type: "text" | "mention" }>> {
  if (!text) return [];
  const names = sortedMentionNames(mentionNames);
  if (names.length === 0 || !text.includes("@")) {
    return [{ type: "text", value: text }];
  }

  const parts: Array<Extract<MessengerTextPart, { type: "text" | "mention" }>> =
    [];
  const lower = text.toLocaleLowerCase("ru");
  let cursor = 0;

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "@") continue;
    if (i > 0) {
      const prev = text[i - 1]!;
      if (!/\s/.test(prev) && prev !== "(" && prev !== "[" && prev !== "«") {
        continue;
      }
    }

    const restLower = lower.slice(i + 1);
    let matchedLength = 0;
    for (const name of names) {
      const needle = normalizeMentionName(name);
      if (!needle || !restLower.startsWith(needle)) continue;
      const end = i + 1 + name.length;
      const next = text[end];
      if (next != null && !/\s|[.,;:!?)\]»]/.test(next)) continue;
      matchedLength = 1 + name.length;
      break;
    }
    if (matchedLength === 0) continue;

    if (i > cursor) {
      parts.push({ type: "text", value: text.slice(cursor, i) });
    }
    parts.push({ type: "mention", value: text.slice(i, i + matchedLength) });
    cursor = i + matchedLength;
    i = cursor - 1;
  }

  if (cursor < text.length) {
    parts.push({ type: "text", value: text.slice(cursor) });
  }
  return parts.length > 0 ? parts : [{ type: "text", value: text }];
}

function splitUrls(text: string): MessengerTextPart[] {
  if (!text) return [];
  const parts: MessengerTextPart[] = [];
  let lastIndex = 0;
  const re = new RegExp(URL_RE.source, URL_RE.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) != null) {
    const value = match[0] ?? "";
    if (match.index > lastIndex) {
      parts.push({ type: "text", value: text.slice(lastIndex, match.index) });
    }
    const href = value.startsWith("/") ? value : value;
    const location =
      value.startsWith("/e/") || href.includes("/e/")
        ? tryParseCrmPath(value)
        : null;
    const crmLocation =
      location?.type === "record" || location?.type === "entity"
        ? location
        : null;
    parts.push({
      type: "link",
      value,
      href,
      location: crmLocation,
    });
    lastIndex = match.index + value.length;
  }
  if (lastIndex < text.length) {
    parts.push({ type: "text", value: text.slice(lastIndex) });
  }
  return parts;
}

/**
 * Split message body into plain text, `@Имя` mentions (matched against known
 * names) and auto-detected links.
 */
export function splitMessengerText(
  text: string,
  mentionNames: readonly string[] = [],
): MessengerTextPart[] {
  if (!text) return [];
  const parts: MessengerTextPart[] = [];
  for (const part of splitUrls(text)) {
    if (part.type !== "text") {
      parts.push(part);
      continue;
    }
    parts.push(...splitTextWithMentions(part.value, mentionNames));
  }
  return parts;
}

/**
 * Prefill compose text with `@Автор, ` when starting / switching a reply.
 * Replaces a previous auto-address if the reply target changed.
 */
export function buildMessengerReplyDraftText(
  text: string,
  authorName: string,
  previousAuthorName?: string | null,
): string {
  const mention = `@${authorName.trim()}`;
  if (mention === "@") return text;

  let body = text.trimStart();
  const previous = previousAuthorName?.trim();
  if (previous) {
    const prevMention = `@${previous}`;
    if (body.startsWith(`${prevMention}, `)) {
      body = body.slice(prevMention.length + 2);
    } else if (body.startsWith(`${prevMention},`)) {
      body = body.slice(prevMention.length + 1).trimStart();
    } else if (body.startsWith(`${prevMention} `)) {
      body = body.slice(prevMention.length + 1);
    } else if (body === prevMention) {
      body = "";
    }
  }

  if (
    body === mention ||
    body === `${mention},` ||
    body.startsWith(`${mention}, `) ||
    body.startsWith(`${mention} `) ||
    body.startsWith(`${mention},`) ||
    body.startsWith(`${mention}\n`)
  ) {
    return body === mention || body === `${mention},` ? `${mention}, ` : body;
  }

  return body ? `${mention}, ${body}` : `${mention}, `;
}
