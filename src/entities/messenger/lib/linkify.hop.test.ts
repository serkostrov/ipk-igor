/**
 * Messenger text split: links, @mentions, reply address helper.
 * Run: npx --yes vite-node src/entities/messenger/lib/linkify.hop.test.ts
 */
import { buildMessengerReplyDraftText, splitMessengerText } from "./linkify";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const names = ["Милиус Марина Сергеевна", "Милиус", "Иванов Иван"];

  const parts = splitMessengerText(
    "@Милиус Марина Сергеевна, строки не добавляются. См. https://example.com/x",
    names,
  );
  assert(parts[0]?.type === "mention", "leading mention");
  assert(
    parts[0]?.type === "mention" &&
      parts[0].value === "@Милиус Марина Сергеевна",
    "full FIO mention wins over short name",
  );
  assert(
    parts.some(
      (part) => part.type === "link" && part.value.includes("example.com"),
    ),
    "url after mention",
  );

  assert(
    buildMessengerReplyDraftText("", "Иванов Иван") === "@Иванов Иван, ",
    "empty draft gets address",
  );
  assert(
    buildMessengerReplyDraftText("привет", "Иванов Иван") ===
      "@Иванов Иван, привет",
    "prepends address before typed text",
  );
  assert(
    buildMessengerReplyDraftText(
      "@Петров Пётр, текст",
      "Иванов Иван",
      "Петров Пётр",
    ) === "@Иванов Иван, текст",
    "switching reply replaces previous address",
  );
  assert(
    buildMessengerReplyDraftText("@Иванов Иван, уже", "Иванов Иван") ===
      "@Иванов Иван, уже",
    "keeps existing address to same author",
  );

  console.log("linkify.hop.test.ts: ok");
}

main();
