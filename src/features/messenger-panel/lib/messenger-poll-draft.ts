import type { MessengerPollInput } from "@/entities/messenger";
import { joinDatetime, splitDatetime } from "@/shared/lib/format-date";

export const MESSENGER_POLL_MAX_OPTIONS = 12;
export const MESSENGER_POLL_MIN_OPTIONS = 2;

export type MessengerPollDraft = {
  question: string;
  allowMultiple: boolean;
  endsAt: string;
  options: string[];
};

export function emptyMessengerPollDraft(): MessengerPollDraft {
  return {
    question: "",
    allowMultiple: false,
    endsAt: "",
    options: ["", ""],
  };
}

/** Validates and builds RPC payload; throws a Russian error on bad input. */
export function buildMessengerPollInput(
  draft: MessengerPollDraft,
): MessengerPollInput {
  const question = draft.question.trim();
  if (!question) throw new Error("Укажите вопрос опроса");

  const options = draft.options.map((item) => item.trim()).filter(Boolean);
  if (options.length < MESSENGER_POLL_MIN_OPTIONS) {
    throw new Error("Добавьте минимум два варианта ответа");
  }
  if (options.length > MESSENGER_POLL_MAX_OPTIONS) {
    throw new Error("Слишком много вариантов ответа");
  }

  let endsAt: string | null = null;
  const endsRaw = draft.endsAt.trim();
  if (endsRaw) {
    const { date, time } = splitDatetime(endsRaw);
    if (!date) throw new Error("Некорректный срок опроса");
    const iso = new Date(joinDatetime(date, time || "00:00")).toISOString();
    if (Number.isNaN(Date.parse(iso))) {
      throw new Error("Некорректный срок опроса");
    }
    if (new Date(iso).getTime() <= Date.now()) {
      throw new Error("Срок опроса должен быть в будущем");
    }
    endsAt = iso;
  }

  return {
    question,
    allowMultiple: draft.allowMultiple,
    endsAt,
    options,
  };
}
