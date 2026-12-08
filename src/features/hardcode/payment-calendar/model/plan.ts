import {
  addBusinessDays,
  addCalendarDays,
  extractIsoDate,
} from "@/shared/lib/business-days";
import { isRussianBusinessDay } from "@/shared/lib/russian-business-days";
import { roundMoney } from "../../deal-card/model/calculations";
import { splitPaymentAmount } from "./amounts";
import type { CalendarStage, DaysKind, PlannedPart } from "./types";

function addDays(iso: string, days: number, kind: DaysKind): string {
  return kind === "business"
    ? addBusinessDays(iso, days, isRussianBusinessDay)
    : addCalendarDays(iso, days);
}

/** Дата окончания приёмки = окончание этапа + срок приёмки. */
export function resolveAcceptanceDate(stage: CalendarStage): string | null {
  const end = extractIsoDate(stage.endDate);
  if (!end) return null;
  return addDays(end, stage.acceptanceDays, stage.acceptanceKind);
}

/**
 * Плановая дата аванса в колонке «План. дата»:
 * «Дата аванса» + «Приёмка этапа» (`daysCount`, календарные / рабочие).
 */
export function resolveAdvanceDueDate(stage: CalendarStage): string | null {
  const base = extractIsoDate(stage.advanceDate);
  if (!base) return null;
  if (stage.acceptanceDays <= 0) return base;
  return addDays(base, stage.acceptanceDays, stage.acceptanceKind);
}

/**
 * Дата постоплаты = окончание этапа + приёмка + отсрочка по договору.
 * Оба периода из `daysCount`, считаются последовательно, каждый со своим типом.
 */
export function resolvePostpayDate(stage: CalendarStage): string | null {
  const accepted = resolveAcceptanceDate(stage);
  if (!accepted) return null;
  return addDays(accepted, stage.deferralDays, stage.deferralKind);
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
