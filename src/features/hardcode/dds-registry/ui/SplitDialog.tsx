/**
 * «Разбить сумму»: an operation is replaced by 2–20 parts — full operations
 * on its wallet and date with their own amount, article and details. The
 * server writes the split atomically; the screens that show the parts and
 * the parts they replaced re-read them. Everything the dialog shows
 * about records comes from the server: the split with its source's date,
 * wallet and amount, and the options of its pickers (counterparties,
 * projects, articles), read as the user searches — locally it reads the
 * entities only.
 */

import { useCallback, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  getCurrentUserRecordId,
  invalidateErEntityRecords,
  parseEntityRelationIds,
  RelationSelect,
  resolveEntityListFieldOptions,
  useEntityConfig,
  useErDisplayValueContext,
  type Entity,
  type RelationRecordOption,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getErrorMessage } from "@/shared/lib/error-message";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Loader } from "@/shared/ui/loader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import type { DdsOperationsConfig } from "../../finance-dashboards/model/dds-settings";
import { formatMoney } from "../../finance-dashboards/lib/format";
import {
  fetchPaymentAllocations,
  notifyPaymentCalendarDdsChanged,
} from "../../payment-calendar";
import {
  fetchDdsArticleOptions,
  fetchDdsRelationOptions,
  fetchDdsSplit,
  saveDdsSplit,
} from "../api/registry-api";
import {
  ddsAmountField,
  ddsNameFieldId,
  ddsOperationFields,
  formatKopecks,
  splitKopecksEvenly,
  toKopecks,
} from "../model/operation-values";
import {
  SPLIT_MAX_PARTS,
  SPLIT_MIN_PARTS,
  buildSplitParts,
  initialSplitDraft,
  splitDraftIssue,
  splitDraftSum,
  type DdsSplitPartDraft,
  type SplitDraftIssue,
} from "../model/split";
import type { DdsRelationSlot, DdsSplitRecord } from "../model/types";
import { DialogField } from "./DialogField";

const NONE = "__none";

/** Option ids of the two directions, with the names the movement field gives them. */
const MOVEMENT_NAMES: Record<"income" | "expense", string> = {
  income: "Поступление",
  expense: "Выбытие",
};

const ISSUE_MESSAGE: Record<SplitDraftIssue, string> = {
  count: `Частей должно быть от ${SPLIT_MIN_PARTS} до ${SPLIT_MAX_PARTS}`,
  empty: "Сумма каждой части должна быть больше нуля",
  article: "Укажите статью у каждой части",
  remainder: "Сумма частей должна совпадать с суммой операции",
};

type PartRow = { key: string; draft: DdsSplitPartDraft };

/** Titles of the records the source and the parts point to, per relation slot. */
type SplitTitles = Record<DdsRelationSlot, RelationRecordOption[]>;

/** The first records the source and the parts point to through a relation field. */
function linkedIds(record: DdsSplitRecord, fieldId: string | null): string[] {
  if (!fieldId) return [];
  const ids = new Set<string>();
  for (const operation of [record.source, ...record.parts]) {
    const id = parseEntityRelationIds(operation.values[fieldId])[0];
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Text of a display value of the source (a dash when there is none). */
function displayText(value: string | null): string {
  return value?.trim() || "—";
}

function toRows(drafts: readonly DdsSplitPartDraft[]): PartRow[] {
  return drafts.map((draft) => ({ key: crypto.randomUUID(), draft }));
}

/** One figure of the summary above the parts. */
function SummaryItem({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "warning";
}) {
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground">{label}</div>
      <div
        className={
          tone === "warning"
            ? "truncate font-medium text-amber-700 dark:text-amber-400"
            : "truncate font-medium"
        }
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

function SplitFormBody({
  entity,
  operations,
  record,
  titles,
  onOpenChange,
  onSaved,
}: {
  entity: Entity;
  operations: DdsOperationsConfig;
  record: DdsSplitRecord;
  /** Titles of the records the source and the parts point to. */
  titles: SplitTitles;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { entities } = useEntityConfig();
  const fields = useMemo(() => ddsOperationFields(operations), [operations]);
  // The parts' formulas read their own values only: the context needs the
  // entities, not records.
  const ctx = useErDisplayValueContext(null);
  // The pickers read their options on the server as the user searches; the
  // titles already read keep the current values labelled.
  const viewer = useMemo(() => ({ userId: getCurrentUserRecordId() }), []);
  const counterpartyLoader = useCallback(
    (search: string, ids: readonly string[]) =>
      fetchDdsRelationOptions(viewer, "counterparty", { search, ids }),
    [viewer],
  );
  const projectLoader = useCallback(
    (search: string, ids: readonly string[]) =>
      fetchDdsRelationOptions(viewer, "project", { search, ids }),
    [viewer],
  );
  // An article reads as «parent / article»; transfer articles never split.
  const articleLoader = useCallback(
    async (search: string, ids: readonly string[]) => {
      const articles = await fetchDdsArticleOptions(viewer, {
        search,
        ids,
        transfersOnly: false,
      });
      return articles.map((article) => ({
        id: article.id,
        label: article.parentName
          ? `${article.parentName} / ${article.name}`
          : article.name,
      }));
    },
    [viewer],
  );
  const nameFieldId = ddsNameFieldId(entity);
  const [rows, setRows] = useState<PartRow[]>(() =>
    toRows(
      initialSplitDraft({
        source: record.source,
        parts: record.parts,
        fields,
        nameFieldId,
      }),
    ),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountFieldId = ddsAmountField(fields);
  const sourceAmount = amountFieldId
    ? (record.source.values[amountFieldId] ?? "")
    : "";
  const sourceKopecks = toKopecks(sourceAmount);

  const movementField = fields.movement
    ? entity.fields.find((item) => item.id === fields.movement)
    : undefined;
  const movementItems = useMemo(() => {
    const names = new Map(
      (movementField
        ? resolveEntityListFieldOptions(movementField, entities)
        : []
      ).map((option) => [option.id, option.name]),
    );
    return (
      [
        {
          id: operations.movementIncomeOption,
          fallback: MOVEMENT_NAMES.income,
        },
        {
          id: operations.movementExpenseOption,
          fallback: MOVEMENT_NAMES.expense,
        },
      ] as const
    ).flatMap((item) =>
      item.id
        ? [{ id: item.id, name: names.get(item.id) ?? item.fallback }]
        : [],
    );
  }, [
    entities,
    movementField,
    operations.movementExpenseOption,
    operations.movementIncomeOption,
  ]);
  const showMovement = movementItems.length === 2;

  const drafts = rows.map((row) => row.draft);
  const filledKopecks = splitDraftSum(drafts);
  const remainderKopecks = sourceKopecks - filledKopecks;
  const sourceAllocations = useAsyncValue(
    () => fetchPaymentAllocations(record.source.id).catch(() => []),
    [record.source.id],
  );
  const sourceAllocatedTotal =
    sourceAllocations.status === "ready"
      ? sourceAllocations.value.reduce((sum, item) => sum + item.amount, 0)
      : 0;

  const updatePart = (key: string, patch: Partial<DdsSplitPartDraft>) =>
    setRows((prev) =>
      prev.map((row) =>
        row.key === key ? { ...row, draft: { ...row.draft, ...patch } } : row,
      ),
    );
  const addPart = () =>
    setRows((prev) =>
      prev.length >= SPLIT_MAX_PARTS
        ? prev
        : [
            ...prev,
            {
              key: crypto.randomUUID(),
              draft: { ...prev[0].draft, amount: "" },
            },
          ],
    );
  const removePart = (key: string) =>
    setRows((prev) => prev.filter((row) => row.key !== key));
  const splitEvenly = () =>
    setRows((prev) =>
      prev.map((row, index) => ({
        ...row,
        draft: {
          ...row.draft,
          amount: formatKopecks(
            splitKopecksEvenly(sourceKopecks, prev.length)[index],
          ),
        },
      })),
    );

  async function handleSave() {
    const issue = splitDraftIssue(drafts, sourceAmount);
    if (issue) {
      setError(ISSUE_MESSAGE[issue]);
      return;
    }
    const values = buildSplitParts({
      entity,
      ctx,
      fields,
      source: record.source.values,
      drafts,
      nameFieldId,
    });
    setSaving(true);
    setError(null);
    try {
      const result = await saveDdsSplit(
        { userId: getCurrentUserRecordId() },
        record.source.id,
        values,
      );
      // The server is done: re-read what shows the parts and what they replaced.
      invalidateErEntityRecords(entity.id, [
        ...result.deleted.map((deleted) => deleted.id),
        ...result.records.map((part) => part.id),
      ]);
      notifyPaymentCalendarDdsChanged();
      toast.success(
        record.parts.length > 0 ? "Разбивка изменена" : "Сумма разбита",
      );
      onSaved?.();
      onOpenChange(false);
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Не удалось разбить сумму"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {record.parts.length > 0 ? "Изменить разбивку" : "Разбить сумму"}
        </DialogTitle>
        <DialogDescription>
          Операция заменяется частями на том же кошельке и в ту же дату. Сама
          операция сохраняется — разбивку можно отменить.
        </DialogDescription>
      </DialogHeader>

      <dl className="grid gap-3 rounded-md border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2 lg:grid-cols-5">
        <SummaryItem
          label="Дата"
          value={
            record.display.entryDate
              ? formatDateDisplay(record.display.entryDate)
              : "—"
          }
        />
        <SummaryItem
          label="Юрлицо"
          value={displayText(record.display.legalEntityName)}
        />
        <SummaryItem
          label="Кошелёк"
          value={displayText(record.display.walletName)}
        />
        <SummaryItem
          label="Источник"
          value={
            record.display.amount == null
              ? "—"
              : formatMoney(record.display.amount)
          }
        />
        <SummaryItem
          label="Части"
          value={`${formatMoney(filledKopecks / 100)}${
            remainderKopecks === 0
              ? ""
              : ` (${remainderKopecks > 0 ? "+" : ""}${formatMoney(remainderKopecks / 100)})`
          }`}
          tone={remainderKopecks === 0 ? undefined : "warning"}
        />
      </dl>

      {record.parts.some((part) => part.partCount > 0) ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Некоторые из этих частей сами разбиты — при сохранении их собственные
          части будут удалены.
        </p>
      ) : null}

      {sourceAllocatedTotal > 0 ? (
        <Alert
          variant="warning"
          title="У исходной операции есть привязки к плану оплат"
        >
          Сумма привязок: {formatMoney(sourceAllocatedTotal)}. При разбивке
          привязки остаются на исходнике и не копируются автоматически — после
          сохранения укажите привязки к этапам на созданных частях.
        </Alert>
      ) : null}

      <ul className="grid max-h-[52vh] gap-3 overflow-y-auto pr-1">
        {rows.map((row, index) => {
          const movementItem = movementItems.find(
            (item) => item.id === row.draft.movement,
          );
          return (
            <li
              key={row.key}
              className="grid gap-3 rounded-lg border border-border p-3"
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground">
                  Часть {index + 1}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto text-muted-foreground hover:text-destructive"
                  aria-label={`Удалить часть ${index + 1}`}
                  disabled={rows.length <= SPLIT_MIN_PARTS}
                  onClick={() => removePart(row.key)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>
              </div>
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                {nameFieldId ? (
                  <DialogField label="Название">
                    <Input
                      value={row.draft.name}
                      aria-label={`Название части ${index + 1}`}
                      onChange={(event) =>
                        updatePart(row.key, { name: event.target.value })
                      }
                    />
                  </DialogField>
                ) : null}
                <DialogField label="Сумма">
                  <Input
                    inputMode="decimal"
                    value={row.draft.amount}
                    placeholder="0,00"
                    aria-label={`Сумма части ${index + 1}`}
                    onChange={(event) =>
                      updatePart(row.key, { amount: event.target.value })
                    }
                  />
                </DialogField>
                {fields.counterparty ? (
                  <DialogField label="Контрагент">
                    <RelationSelect
                      options={titles.counterparty}
                      loadOptions={counterpartyLoader}
                      value={row.draft.counterpartyId}
                      onChange={(counterpartyId) =>
                        updatePart(row.key, { counterpartyId })
                      }
                      placeholder="Не выбран"
                      aria-label={`Контрагент части ${index + 1}`}
                    />
                  </DialogField>
                ) : null}
                <DialogField label="Статья / подстатья">
                  <RelationSelect
                    loadOptions={articleLoader}
                    value={row.draft.articleId}
                    onChange={(articleId) => updatePart(row.key, { articleId })}
                    placeholder="Не выбрана"
                    aria-label={`Статья части ${index + 1}`}
                  />
                </DialogField>
                {fields.rbpMonths ? (
                  <DialogField label="РБП (мес.)">
                    <Input
                      inputMode="numeric"
                      value={row.draft.rbpMonths}
                      aria-label={`РБП (мес.) части ${index + 1}`}
                      onChange={(event) =>
                        updatePart(row.key, { rbpMonths: event.target.value })
                      }
                    />
                  </DialogField>
                ) : null}
                {fields.project ? (
                  <DialogField label="Проект">
                    <RelationSelect
                      options={titles.project}
                      loadOptions={projectLoader}
                      value={row.draft.projectId}
                      onChange={(projectId) =>
                        updatePart(row.key, { projectId })
                      }
                      placeholder="Не выбран"
                      aria-label={`Проект части ${index + 1}`}
                    />
                  </DialogField>
                ) : null}
              </div>
              {showMovement ? (
                <DialogField label="Направление" className="max-w-xs">
                  <Select
                    value={movementItem ? row.draft.movement : NONE}
                    onValueChange={(movement) =>
                      updatePart(row.key, {
                        movement: movement && movement !== NONE ? movement : "",
                      })
                    }
                  >
                    <SelectTrigger
                      className="w-full"
                      aria-label={`Направление части ${index + 1}`}
                    >
                      <SelectValue>
                        {movementItem ? (
                          movementItem.name
                        ) : (
                          <span className="text-muted-foreground">
                            Как у статьи
                          </span>
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent searchable={false}>
                      <SelectItem value={NONE}>Как у статьи</SelectItem>
                      {movementItems.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </DialogField>
              ) : null}
            </li>
          );
        })}
      </ul>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={rows.length >= SPLIT_MAX_PARTS}
        onClick={addPart}
      >
        <Plus data-icon="inline-start" aria-hidden />
        Добавить часть
      </Button>

      {error ? <p className="text-xs text-destructive">{error}</p> : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
        >
          Отмена
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={rows.length <= 1}
          onClick={splitEvenly}
        >
          Поровну
        </Button>
        <Button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving
            ? "Сохранение…"
            : record.parts.length > 0
              ? "Сохранить"
              : "Разбить"}
        </Button>
      </DialogFooter>
    </>
  );
}

export type SplitDialogProps = {
  entity: Entity;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The operation to split (or whose split to change); null — closed. */
  sourceId: string | null;
  onSaved?: () => void;
};

export function SplitDialog({
  entity,
  open,
  onOpenChange,
  sourceId,
  onSaved,
}: SplitDialogProps) {
  const settingsQuery = useAsyncValue(loadDdsSettings, []);
  const operations =
    settingsQuery.status === "ready"
      ? (settingsQuery.value?.operations ?? null)
      : null;

  const dataQuery = useAsyncValue(async () => {
    if (!sourceId || !operations) return null;
    const viewer = { userId: getCurrentUserRecordId() };
    const record = await fetchDdsSplit(viewer, sourceId);
    // Titles of the records the source and the parts point to — one read per
    // mapped slot, so the pickers label the current values before they open.
    const fields = ddsOperationFields(operations);
    const titlesOf = (slot: DdsRelationSlot, fieldId: string | null) =>
      fieldId
        ? fetchDdsRelationOptions(viewer, slot, {
            search: null,
            ids: linkedIds(record, fieldId),
          })
        : Promise.resolve([]);
    const [counterparty, project] = await Promise.all([
      titlesOf("counterparty", fields.counterparty),
      titlesOf("project", fields.project),
    ]);
    return { record, titles: { counterparty, project } satisfies SplitTitles };
  }, [sourceId, operations]);
  if (settingsQuery.status === "error") throw settingsQuery.error;
  if (dataQuery.status === "error") throw dataQuery.error;

  const data = dataQuery.status === "ready" ? dataQuery.value : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        {operations && data ? (
          <SplitFormBody
            key={sourceId ?? "split"}
            entity={entity}
            operations={operations}
            record={data.record}
            titles={data.titles}
            onOpenChange={onOpenChange}
            onSaved={onSaved}
          />
        ) : (
          <Loader block label="Загрузка…" />
        )}
      </DialogContent>
    </Dialog>
  );
}
