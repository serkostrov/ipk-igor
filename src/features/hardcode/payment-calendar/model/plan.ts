import { extractIsoDate } from "@/shared/lib/business-days";
import { roundMoney } from "../../deal-card/model/calculations";
import { splitPaymentAmount } from "./amounts";
import { addPaymentPeriodDays } from "./payment-working-days";
import type { CalendarStage, PlannedPart } from "./types";

/** Дата окончания приёмки = окончание этапа + срок приёмки. */
export function resolveAcceptanceDate(stage: CalendarStage): string | null {
  const end = extractIsoDate(stage.endDate);
  if (!end) return null;
  return addPaymentPeriodDays(end, stage.acceptanceDays, stage.acceptanceKind);
}

/**
 * Плановая дата аванса = «Дата аванса» как есть.
 * Приёмка и отсрочка влияют только на постоплату.
 * Если дата выпала на выходной/праздник — следующий рабочий день.
 */
export function resolveAdvanceDueDate(stage: CalendarStage): string | null {
  const base = extractIsoDate(stage.advanceDate);
  if (!base) return null;
  return addPaymentPeriodDays(base, 0, "calendar");
}

/**
 * Дата постоплаты = окончание этапа + приёмка + отсрочка по договору.
 * Периоды считаются последовательно; каждый результат с нерабочего дня
 * переносится на следующий рабочий (календарь настроек + производственный РФ).
 */
export function resolvePostpayDate(stage: CalendarStage): string | null {
  const accepted = resolveAcceptanceDate(stage);
  if (!accepted) return null;
  return addPaymentPeriodDays(accepted, stage.deferralDays, stage.deferralKind);
}

/** Сумма аванса: сумма важнее процента, но не больше стоимости этапа. */
export function resolveAdvanceAmount(stage: CalendarStage): number {
  const cost = stage.cost ?? 0;
  if (stage.condition === "postpay") return 0;
  if (stage.condition === "advance") return roundMoney(cost);
  const raw =
    stage.advanceAmount ??
    (stage.advancePercent != null ? (cost * stage.advancePercent) / 100 : 0);
  return roundMoney(Math.min(cost, Math.max(0, raw)));
}

/** Процент аванса — считается из суммы, если пользователь указал сумму. */
export function resolveAdvancePercent(stage: CalendarStage): number | null {
  const cost = stage.cost ?? 0;
  if (cost <= 0) return null;
  return roundMoney((resolveAdvanceAmount(stage) / cost) * 100);
}

/**
 * Плановые платежи этапа: одна запись (аванс или постоплата) либо две
 * (аванс + постоплата).
 */
export function buildStageParts(stage: CalendarStage): PlannedPart[] {
  const cost = stage.cost;
  if (cost == null || cost <= 0) return [];
  const advance = resolveAdvanceAmount(stage);
  const postpay =
    stage.condition === "advance" ? 0 : roundMoney(cost - advance);
  const net = stage.costWithoutVat;
  const advanceNet =
    advance === 0
      ? 0
      : advance === cost
        ? net
        : advance === stage.advanceAmount &&
            stage.advanceAmountWithoutVat != null
          ? Math.max(
              0,
              Math.min(net ?? Infinity, stage.advanceAmountWithoutVat),
            )
          : splitPaymentAmount({ amount: cost, amountWithoutVat: net }, advance)
              .amountWithoutVat;

  const parts: PlannedPart[] = [];
  if (advance > 0) {
    parts.push({
      key: `${stage.id}:advance`,
      stage,
      kind: "advance",
      dueDate: resolveAdvanceDueDate(stage),
      amount: advance,
      amountWithoutVat: advanceNet,
    });
  }
  if (postpay > 0) {
    parts.push({
      key: `${stage.id}:postpay`,
      stage,
      kind: "postpay",
      dueDate: resolvePostpayDate(stage),
      amount: postpay,
      amountWithoutVat:
        net == null || advanceNet == null ? null : roundMoney(net - advanceNet),
    });
  }
  return parts;
}
