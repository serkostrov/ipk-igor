import { useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { useEntityValueContext, type Entity } from "@/entities/entity";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { roundMoney } from "../../deal-card/model/calculations";
import { dateOrDash, moneyOrDash } from "../../deal-card/model/format";
import { usePaymentAllocations } from "../lib/use-payment-allocations";
import { usePaymentCalendar } from "../lib/use-payment-calendar";
import {
  paymentReceiptPreset,
  reconcileReceiptPreset,
} from "../model/plan-records";
import { KIND_LABELS } from "../model/labels";
import { readDdsOperationFromValues } from "../model/operation-draft";
import {
  parsePlanLinkAmount,
  planLinkKey,
  sumPlanLinks,
  type PlanLinkItem,
} from "../model/plan-links";
import type { PaymentRow } from "../model/types";

const MAX_OPTIONS = 100;

function rowKey(row: PaymentRow) {
  return `${row.stage.id}:${row.kind}`;
}

function availableAmount(row: PaymentRow, recordId: string) {
  const coveredByOthers = row.receipts.reduce(
    (sum, share) => sum + (share.receiptId === recordId ? 0 : share.amount),
    0,
  );
  return Math.max(0, roundMoney(row.amount - coveredByOthers));
}

function rowTitle(row: PaymentRow) {
  const contract = row.stage.contract?.name;
  return `${contract ? `${contract} · ` : ""}${row.stage.name} · ${KIND_LABELS[row.kind]}`;
}

/**
 * «Плановое поступление» block of the ДДС form: for an incoming operation the
 * user picks the planned payments it covers - they become fact in the calendar.
 */
export function PaymentPlanLinkSection({
  entity,
  recordId,
  values,
  items,
  onChange,
  onFill,
  initialPreset,
}: {
  entity: Entity;
  recordId: string;
  values: Record<string, string>;
  /** `null` — untouched: show the links saved earlier. */
  items: PlanLinkItem[] | null;
  initialPreset?: Record<string, string>;
  onFill?: (values: Record<string, string>) => void;
  onChange: (items: PlanLinkItem[]) => void;
}) {
  const ctx = useEntityValueContext();
  const { ready, calendar, sources, today } = usePaymentCalendar({
    openForDdsId: recordId,
  });
  const allocations = usePaymentAllocations(recordId);
  const automaticValues = useRef<Record<string, string>>(initialPreset ?? {});
  const [search, setSearch] = useState("");

  const saved = useMemo(
    () => (allocations.status === "ready" ? allocations.value : []),
    [allocations],
  );
  const current = useMemo<PlanLinkItem[]>(
    () =>
      items ??
      saved.map((item) => ({
        stageId: item.stageId,
        partKind: item.partKind,
        amountText: String(item.amount),
      })),
    [items, saved],
  );

  const operation = useMemo(
    () => readDdsOperationFromValues(ctx, sources, entity, recordId, values),
    [ctx, sources, entity, recordId, values],
  );

  const rowByKey = useMemo(
    () => new Map((calendar?.rows ?? []).map((row) => [rowKey(row), row])),
    [calendar],
  );
  const chosen = useMemo(
    () => new Set(current.map((item) => planLinkKey(item))),
    [current],
  );
  const candidates = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("ru");
    return (calendar?.rows ?? [])
      .filter((row) => {
        if (row.kind === "request") return false;
        if (chosen.has(rowKey(row))) return false;
        if (availableAmount(row, recordId) <= 0) return false;
        return (
          !needle || rowTitle(row).toLocaleLowerCase("ru").includes(needle)
        );
      })
      .sort((a, b) => {
        const mine = (row: PaymentRow) =>
          operation?.counterpartyId != null &&
          row.stage.counterparty?.id === operation.counterpartyId
            ? 0
            : 1;
        return mine(a) - mine(b);
      })
      .slice(0, MAX_OPTIONS);
  }, [calendar, chosen, operation, recordId, search]);

  if (operation?.direction !== "income" && !current.length) return null;

  const operationAmount = operation?.amount ?? null;
  const linked = sumPlanLinks(current);
  const left =
    operationAmount == null
      ? null
      : Math.round((operationAmount - linked) * 100) / 100;

  function changeSelection(next: PlanLinkItem[]) {
    if (onFill && sources) {
      const presets = next.map((item) => {
        const row = rowByKey.get(planLinkKey(item));
        return row ? paymentReceiptPreset(entity, sources, row, today) : {};
      });
      const { patch, automatic } = reconcileReceiptPreset(
        entity,
        values,
        automaticValues.current,
        presets,
        current.length === 0,
      );
      automaticValues.current = automatic;
      onFill(patch);
    }
    onChange(next);
  }

  function add(key: string) {
    const row = rowByKey.get(key);
    if (!row || row.kind === "request") return;
    const available = availableAmount(row, recordId);
    const suggested =
      left == null ? available : Math.min(available, Math.max(left, 0));
    changeSelection([
      ...current,
      {
        stageId: row.stage.id,
        partKind: row.kind,
        amountText: suggested > 0 ? String(suggested) : "",
      },
    ]);
  }

  return (
    <section className="shrink-0 overflow-hidden rounded-xl border border-border bg-muted/25">
      <header className="flex h-9 items-center border-b border-border bg-foreground/[0.045] px-3.5">
        <h3 className="text-[11px] font-semibold tracking-wide text-foreground/65 uppercase">
          Плановое поступление
        </h3>
      </header>
      <div className="flex flex-col gap-3 p-3">
        <p className="text-xs text-muted-foreground">
          Привяжите поступление к плановым платежам из платежного календаря —
          привязанная сумма станет фактической.
        </p>

        {!ready ? (
          <p className="text-xs text-muted-foreground">Загрузка плана…</p>
        ) : (
          <>
            {items === null &&
            !saved.length &&
            calendar?.rows.some((row) =>
              row.receipts.some(
                (share) => share.receiptId === recordId && !share.manual,
              ),
            ) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => onChange([])}
              >
                Оставить нераспределённым
              </Button>
            ) : null}
            {items?.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                После сохранения поступление останется нераспределённым.
              </p>
            ) : null}
            {current.map((item) => {
              const key = planLinkKey(item);
              const row = rowByKey.get(key);
              return (
                <div
                  key={key}
                  className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {row ? rowTitle(row) : "Плановый платёж не найден"}
                    </p>
                    {row ? (
                      <p className="text-xs text-muted-foreground">
                        План {moneyOrDash(row.amount)} · срок{" "}
                        {dateOrDash(row.dueDate)}
                      </p>
                    ) : null}
                  </div>
                  <Input
                    value={item.amountText}
                    inputMode="decimal"
                    aria-label="Сумма привязки"
                    className="h-8 w-28 text-right tabular-nums"
                    onChange={(event) =>
                      onChange(
                        current.map((entry) =>
                          planLinkKey(entry) === key
                            ? { ...entry, amountText: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Убрать привязку"
                    onClick={() =>
                      changeSelection(
                        current.filter((entry) => planLinkKey(entry) !== key),
                      )
                    }
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              );
            })}

            <div className="flex items-center gap-2">
              <Input
                value={search}
                placeholder="Найти договор или этап"
                aria-label="Поиск планового платежа"
                className="h-8 flex-1"
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select
                value=""
                onValueChange={(next) => next && add(String(next))}
              >
                <SelectTrigger
                  size="sm"
                  className="h-8 w-56"
                  aria-label="Добавить плановый платёж"
                >
                  <Plus className="size-3.5" aria-hidden />
                  <SelectValue>Добавить плановый платёж</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {candidates.length === 0 ? (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">
                      Нет подходящих платежей
                    </div>
                  ) : (
                    candidates.map((row) => (
                      <SelectItem key={rowKey(row)} value={rowKey(row)}>
                        {rowTitle(row)} · {dateOrDash(row.dueDate)} · ост.{" "}
                        {moneyOrDash(availableAmount(row, recordId))}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>

            <p className="text-xs text-muted-foreground tabular-nums">
              Привязано {moneyOrDash(linked)}
              {operationAmount != null
                ? ` из ${moneyOrDash(operationAmount)}`
                : ""}
              {left != null && left < 0 ? (
                <span className="text-destructive">
                  {" "}
                  · превышение суммы операции
                </span>
              ) : null}
              {current.some(
                (item) =>
                  !Number.isFinite(parsePlanLinkAmount(item.amountText)),
              ) ? (
                <span className="text-destructive"> · проверьте суммы</span>
              ) : null}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
