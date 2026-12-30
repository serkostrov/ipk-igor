import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { RecordLink } from "@/shared/ui/app-location-link";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { extractIsoDate } from "@/shared/lib/business-days";
import {
  clearLinkedFieldLookupCache,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  isEntityNameField,
  refreshEntityRecordsByIds,
  resolveRelationRecordLabel,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { roundMoney } from "../../deal-card/model/calculations";
import { splitPaymentRequestPart } from "../api/split-payment-api";
import { sendPaymentRequestToPay } from "../api/send-payment-to-pay-api";

function findField(
  entity: Entity,
  names: readonly string[],
  types?: readonly string[],
) {
  const wanted = names.map((name) =>
    name
      .trim()
      .toLocaleLowerCase("ru")
      .replaceAll("ё", "е")
      .replace(/\s+/g, " "),
  );
  return (
    entity.fields.find((field) => {
      const name = field.name
        .trim()
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е")
        .replace(/\s+/g, " ");
      if (!wanted.includes(name)) return false;
      if (types && !types.includes(field.type)) return false;
      return true;
    }) ?? null
  );
}

function recordLabel(entity: Entity, record: EntityRecord): string {
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const name = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  return name || "Без названия";
}

function parseAmount(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const clean = raw.trim().replace(/\s+/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

function formatMoney(value: number | null): string {
  if (value == null) return "—";
  return new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Founder split UI on «Распределение платежей»: cut a part into a new
 * request+registry row (stage «В оплате»). Remainder stays on the open task
 * until the outcome «Остаток в оплату».
 */
export function PaymentDistributionSplitPanel({
  entity,
  record,
  readOnly = false,
  context = "task",
  hideIntro = false,
  onSplit,
}: {
  entity: Entity;
  record: EntityRecord;
  readOnly?: boolean;
  /** Task keeps remainder on the open assignment; registry leaves it on the source. */
  context?: "task" | "registry";
  hideIntro?: boolean;
  onSplit?: () => void;
}) {
  const { entities } = useEntityConfig();
  const netField = useMemo(
    () =>
      findField(entity, [
        "Сумма платежа (без НДС)",
        "Сумма полатежа (без НДС)",
        "Сумма без НДС",
      ]),
    [entity],
  );
  const dateField = useMemo(
    () =>
      findField(
        entity,
        ["Согласованная плановая дата", "Плановая дата"],
        ["datetime"],
      ),
    [entity],
  );
  const desiredDateField = useMemo(
    () =>
      findField(
        entity,
        ["Желаемая дата платежа", "Дата платежа"],
        ["datetime"],
      ),
    [entity],
  );
  const sourceField = useMemo(
    () => findField(entity, ["Исходная заявка"], ["relation"]),
    [entity],
  );
  const counterpartyField = useMemo(
    () => findField(entity, ["Контрагент"], ["relation", "lookup"]),
    [entity],
  );
  const articleField = useMemo(
    () => findField(entity, ["Статья затрат"], ["relation", "lookup"]),
    [entity],
  );

  const [amountText, setAmountText] = useState("");
  const [dateOverride, setDateOverride] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const liveValue = useAsyncValue(async () => {
    // reloadTick re-reads the remainder after a successful split.
    void reloadTick;
    const liveEntity = entities.find((item) => item.id === entity.id);
    return (
      (liveEntity ? await getEntityRecordById(liveEntity, record.id) : null) ??
      record
    );
  }, [entities, entity.id, record, reloadTick]);
  const live = liveValue.status === "ready" ? liveValue.value : record;

  const remainder = parseAmount(
    netField ? live.values[netField.id] : undefined,
  );
  const liveAgreedDate = dateField
    ? (live.values[dateField.id] ?? "").trim().slice(0, 10)
    : "";
  const liveDesiredDate = desiredDateField
    ? (live.values[desiredDateField.id] ?? "").trim().slice(0, 10)
    : "";
  const liveDate = liveAgreedDate || liveDesiredDate;
  const dateText = dateOverride ?? liveDate;

  const partsValue = useAsyncValue(async () => {
    if (!sourceField) return [] as EntityRecord[];
    // reloadTick forces a fresh lookup after a successful split.
    void reloadTick;
    return getEntityRecordsLinkedByField(entity, sourceField.id, live.id);
  }, [entity, live.id, sourceField, reloadTick]);

  const parts = partsValue.status === "ready" ? partsValue.value : [];

  const counterpartyLabel = useMemo(() => {
    if (!counterpartyField) return "";
    const raw = (live.values[counterpartyField.id] ?? "").trim();
    if (!raw) return "";
    if (counterpartyField.type !== "relation") return raw;
    const targetId = counterpartyField.relationEntityId?.trim() ?? "";
    const target = targetId
      ? entities.find((item) => item.id === targetId)
      : null;
    return resolveRelationRecordLabel(target, raw, entities) ?? raw;
  }, [counterpartyField, entities, live.values]);

  const articleLabel = useMemo(() => {
    if (!articleField) return "";
    const raw = (live.values[articleField.id] ?? "").trim();
    if (!raw) return "";
    if (articleField.type !== "relation") return raw;
    const targetId = articleField.relationEntityId?.trim() ?? "";
    const target = targetId
      ? entities.find((item) => item.id === targetId)
      : null;
    return resolveRelationRecordLabel(target, raw, entities) ?? raw;
  }, [articleField, entities, live.values]);

  if (readOnly) return null;

  async function handleSendRemainder() {
    const paymentDate = extractIsoDate(dateText);
    if (!paymentDate) {
      toast.warning("Укажите дату платежа");
      return;
    }
    if (remainder == null || remainder <= 0) {
      toast.warning("Не удалось прочитать остаток заявки");
      return;
    }
    setBusy(true);
    try {
      const result = await sendPaymentRequestToPay({
        requestId: live.id,
        paymentDate,
      });
      await refreshEntityRecordsByIds([result.requestId, result.paymentId]);
      clearLinkedFieldLookupCache();
      onSplit?.();
      toast.success("Остаток переведён в оплату");
    } catch (error: unknown) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось перевести остаток в оплату",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSplit() {
    const amount = parseAmount(amountText);
    if (amount == null || amount <= 0) {
      toast.warning("Укажите сумму отделения больше 0");
      return;
    }
    if (remainder == null) {
      toast.warning("Не удалось прочитать остаток заявки");
      return;
    }
    const rounded = roundMoney(amount);
    if (rounded >= remainder) {
      toast.warning(
        context === "registry"
          ? "Отделяемая сумма должна быть меньше остатка"
          : "Отделяемая сумма должна быть меньше остатка — для всего остатка нажмите «Остаток в оплату»",
      );
      return;
    }
    setBusy(true);
    try {
      const result = await splitPaymentRequestPart({
        requestId: live.id,
        splitAmount: rounded,
        paymentDate: dateText.trim() || null,
      });
      await refreshEntityRecordsByIds([
        result.requestId,
        result.newRequestId,
        result.newPaymentId,
        result.paymentId,
      ]);
      clearLinkedFieldLookupCache();
      setAmountText("");
      setReloadTick((tick) => tick + 1);
      onSplit?.();
      toast.success(
        `Отделено ${formatMoney(result.splitAmount)} ₽ · остаток ${formatMoney(result.remainder)} ₽`,
      );
    } catch (error: unknown) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось отделить сумму",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
      data-testid="payment-distribution-split-panel"
    >
      {hideIntro ? null : (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-foreground">
            Дробление платежа
          </p>
          <p className="text-xs text-muted-foreground">
            {context === "registry"
              ? "Отделённая часть уходит в «В оплате» отдельной заявкой и записью реестра. Остаток остаётся в исходной заявке и в текущей записи реестра."
              : "Отделённая часть уходит в «В оплате» отдельной заявкой и записью реестра. Остаток оставляйте кнопкой задания."}
          </p>
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Остаток без НДС
          </p>
          <p className="text-base font-semibold tabular-nums text-foreground">
            {formatMoney(remainder)} ₽
          </p>
        </div>
        <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Контрагент
          </p>
          <p className="truncate text-sm text-foreground">
            {counterpartyLabel || "—"}
          </p>
        </div>
        <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Статья
          </p>
          <p className="truncate text-sm text-foreground">
            {articleLabel || "—"}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label className="text-xs font-medium">
            Сумма отделения (без НДС)
          </Label>
          <Input
            inputMode="decimal"
            value={amountText}
            onChange={(event) => setAmountText(event.target.value)}
            placeholder="0,00"
            disabled={busy}
            data-testid="payment-distribution-split-amount"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label className="text-xs font-medium">
            Дата части (опционально)
          </Label>
          <Input
            type="date"
            value={dateText}
            onChange={(event) => setDateOverride(event.target.value)}
            disabled={busy || !dateField}
          />
        </div>
        <Button
          type="button"
          size="sm"
          className="h-9"
          disabled={busy || remainder == null || remainder <= 0}
          onClick={() => void handleSplit()}
          data-testid="payment-distribution-split-submit"
        >
          {busy ? "Отделение…" : "Отделить в оплату"}
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          Уже отделённые части
        </p>
        {parts.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
            Пока нет отделённых частей
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {parts.map((part) => {
              const amount = parseAmount(
                netField ? part.values[netField.id] : undefined,
              );
              return (
                <li
                  key={part.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                >
                  <RecordLink
                    entityId={entity.id}
                    recordId={part.id}
                    className="truncate font-medium text-foreground hover:underline"
                  >
                    {recordLabel(entity, part)}
                  </RecordLink>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatMoney(amount)} ₽
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {context === "registry" ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold text-foreground">
              Остаток в оплату
            </p>
            <p className="text-xs text-muted-foreground">
              Весь остаток уходит в «В оплате». Нужна только согласованная дата.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Label className="text-xs font-medium">Дата платежа</Label>
              <Input
                type="date"
                value={dateText}
                onChange={(event) => setDateOverride(event.target.value)}
                disabled={busy || !dateField}
                data-testid="payment-distribution-remainder-date"
              />
            </div>
            <Button
              type="button"
              size="sm"
              className="h-9"
              disabled={
                busy ||
                remainder == null ||
                remainder <= 0 ||
                !extractIsoDate(dateText)
              }
              onClick={() => void handleSendRemainder()}
              data-testid="payment-distribution-remainder-submit"
            >
              {busy ? "Перевод…" : "В оплату"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
