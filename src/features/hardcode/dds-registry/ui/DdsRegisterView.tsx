/**
 * Table view of the DDS operations entity page. The page keeps its generic
 * chrome (header, create / edit dialogs, entity access); this view adds the
 * register itself: the wallet balances and the filters above the journal,
 * the search with the turnover totals, the server-paged table
 * (`DdsRegisterTable`), transfers and splits between operations, and the
 * XLSX export. Every figure comes from the `dds_registry_*` RPCs — the view
 * never reads client-loaded records.
 */

import { useEffect, useMemo, useState } from "react";
import {
  ArchiveRestore,
  ArrowLeftRight,
  Copy,
  Download,
  Eye,
  Pencil,
  Search,
  Split,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import {
  canEntity,
  useCurrentRole,
  useDdsLevel,
  type DdsLevel,
} from "@/entities/access";
import {
  addEntityRecord,
  appendEntityRecord,
  getCurrentUserRecordId,
  getEntityRecordById,
  normalizeEntityDecimalInput,
  removeEntityRecordsLocal,
  type Entity,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import {
  ClearableFilter,
  filterClearPadClass,
  filterControlClass,
} from "@/shared/ui/filter-controls";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Loader } from "@/shared/ui/loader";
import { Switch } from "@/shared/ui/switch";
import { TablePagination } from "@/shared/ui/table-pagination";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { notifyError } from "@/shared/lib/notify";
import {
  DDS_EXPENSE_AMOUNT_CLASS,
  DDS_INCOME_AMOUNT_CLASS,
} from "../../dds/amount-tone";
import { DDS_FILTER_ALL, DdsFilterSelect } from "../../dds/ui/DdsFilterSelect";
import { DdsWalletSummaryTable } from "../../dds/wallet-summary/ui";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { notifyPaymentCalendarDdsChanged } from "../../payment-calendar";
import { formatMoney } from "../../finance-dashboards/lib/format";
import {
  deleteDdsArchive,
  deleteDdsCorrection,
  deleteDdsSplit,
  fetchDdsRegistryExport,
  saveDdsArchive,
} from "../api/registry-api";
import { useDdsRegistry } from "../lib/use-dds-registry";
import { useDdsWalletBalances } from "../lib/use-dds-balances";
import { buildDdsBalanceTable } from "../model/balances";
import {
  ddsCanArchive,
  ddsCanCancel,
  ddsCanReplace,
  ddsCanResaveSplit,
  ddsInPlaceEditNotice,
  ddsRowEdit,
} from "../model/correction";
import { ddsOperationFields } from "../model/operation-values";
import { ddsRegistryLines } from "../model/group";
import {
  blankDdsRegistryFilter,
  type DdsRegistryFilter,
  type DdsRegistryOption,
  type DdsRegistryRow,
  type DdsRegistryTotals,
} from "../model/types";
import { downloadDdsRegistryWorkbook } from "./registry-export";
import { DdsRegisterTable } from "./DdsRegisterTable";
import type { DdsRowAction } from "./RegistryRowCells";
import { CorrectionCompareDialog } from "./CorrectionCompareDialog";
import { SplitDialog } from "./SplitDialog";
import { TransferDialog } from "./TransferDialog";

/** The «Все» choice of the filter selects. */
const ALL = DDS_FILTER_ALL;
const PAGE_SIZES = [25, 50, 100, 200] as const;
/** A filter fills its cell of the filters panel. */
const FILTER_CLASS = "w-full";
/** Search is answered by the server — wait for a pause in typing first. */
const SEARCH_DEBOUNCE_MS = 300;

/** What the removal confirmation is about. */
type PendingRemoval =
  /** «Удалить»: the operation leaves for the archive, whole linked group. */
  | { kind: "archive"; row: DdsRegistryRow }
  /** An archived operation goes for good, whole linked group. */
  | { kind: "purge"; row: DdsRegistryRow }
  | { kind: "unsplit"; row: DdsRegistryRow }
  /** `row` is the correction itself or the record it stands in for. */
  | { kind: "uncorrect"; row: DdsRegistryRow };

const REMOVAL_COPY: Record<
  PendingRemoval["kind"],
  { title: string; description: string; confirmLabel: string }
> = {
  archive: {
    title: "Архивировать операцию?",
    description:
      "Операция уйдёт из реестра вместе со всем, что с ней связано: версиями, разбивкой, переводом. Вернуть её можно из архива.",
    confirmLabel: "Архивировать",
  },
  purge: {
    title: "Удалить навсегда?",
    description:
      "Архивная операция будет удалена вместе со всем, что с ней связано, без возможности восстановления.",
    confirmLabel: "Удалить навсегда",
  },
  unsplit: {
    title: "Отменить разбивку?",
    description:
      "Части будут удалены вместе с их собственными разбивками, исходная операция вернётся в реестр.",
    confirmLabel: "Отменить разбивку",
  },
  uncorrect: {
    title: "Отменить исправление?",
    description:
      "Исправление будет удалено вместе с правками, сделанными на его основе. Запись, которую оно заменяло, снова станет действующей.",
    confirmLabel: "Отменить исправление",
  },
};

/** The confirmation copy; a transfer is two operations, not one. */
function removalCopy(kind: PendingRemoval["kind"], row: DdsRegistryRow) {
  if (kind === "archive" && row.transferId) {
    return {
      title: "Архивировать перевод?",
      description:
        "Обе операции перевода уйдут из реестра. Вернуть его можно из архива.",
      confirmLabel: REMOVAL_COPY.archive.confirmLabel,
    };
  }
  if (kind === "purge" && row.transferId) {
    return {
      title: REMOVAL_COPY.purge.title,
      description:
        "Архивный перевод будет удалён вместе с обеими его операциями, без возможности восстановления.",
      confirmLabel: REMOVAL_COPY.purge.confirmLabel,
    };
  }
  return REMOVAL_COPY[kind];
}

/**
 * The source of the split a row's menu works on: the split the row is the
 * source of, else — for a part — the split it came from. A part can be split
 * in its turn, so a row may be both.
 */
function rowSplitSourceId(row: DdsRegistryRow): string {
  return row.isSplitSource ? row.id : (row.splitSourceId ?? row.id);
}

type SelectFilterKey =
  | "movement"
  | "walletId"
  | "safeId"
  | "articleId"
  | "legalId"
  | "counterpartyId"
  | "projectId"
  | "statusId";

const MOVEMENT_OPTIONS: DdsRegistryOption[] = [
  { id: "Поступление", name: "Поступление" },
  { id: "Выбытие", name: "Выбытие" },
];

function entryDateLabel(value: string | null): string {
  return value ? formatDateDisplay(value) : "—";
}

export type DdsRegisterViewProps = {
  entity: Entity;
  /**
   * Open the generic edit dialog for an existing operation; `onSaved` runs
   * once the dialog has saved.
   */
  onEditRecord?: (recordId: string, onSaved?: () => void) => void;
  /**
   * Open the correction dialog for an operation below the viewer's level: the
   * save stands in for the record instead of overwriting it.
   */
  onCorrectRecord?: (recordId: string) => void;
};

export function DdsRegisterView({
  entity,
  onEditRecord,
  onCorrectRecord,
}: DdsRegisterViewProps) {
  const [criteria, setCriteria] = useState<DdsRegistryFilter>(
    blankDdsRegistryFilter,
  );
  const [searchDraft, setSearchDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  /** The typed-but-not-applied range of «Сумма с НДС». */
  const [amountDraft, setAmountDraft] = useState({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [exporting, setExporting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingRemoval | null>(
    null,
  );
  const [transferTarget, setTransferTarget] = useState<{
    linkId: string | null;
  } | null>(null);
  const [splitTarget, setSplitTarget] = useState<string | null>(null);
  /** What to compare: the correction and, for a record it replaced in its turn, that record. */
  const [compareTarget, setCompareTarget] = useState<{
    recordId: string;
    sourceId?: string;
  } | null>(null);

  /** The lines whose details are open, by their key. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const role = useCurrentRole();
  const viewerLevel = useDdsLevel();
  const canCreate = canEntity(role, entity.id, "create");
  const canUpdate = canEntity(role, entity.id, "update");
  const canDelete = canEntity(role, entity.id, "delete");
  const settingsQuery = useAsyncValue(loadDdsSettings, []);
  if (settingsQuery.status === "error") throw settingsQuery.error;
  const settings =
    settingsQuery.status === "ready" ? settingsQuery.value : null;
  const operationFields = useMemo(
    () => (settings ? ddsOperationFields(settings.operations) : null),
    [settings],
  );

  // Any filter change resets to the first page.
  const patchCriteria = (patch: Partial<DdsRegistryFilter>) => {
    setCriteria((prev) => ({ ...prev, ...patch }));
    setPage(1);
  };
  const onSelect = (key: SelectFilterKey) => (next: string) =>
    patchCriteria({ [key]: next === ALL ? null : next });

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const next = searchDraft.trim();
      setSearchQuery((prev) => (prev === next ? prev : next));
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [searchDraft]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setCriteria((prev) => ({
        ...prev,
        amountWithVatFrom: amountDraft.from || null,
        amountWithVatTo: amountDraft.to || null,
      }));
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [amountDraft]);

  const filter = useMemo<DdsRegistryFilter>(
    () => ({ ...criteria, search: searchQuery || null }),
    [criteria, searchQuery],
  );
  const periodValue =
    filter.dateFrom || filter.dateTo
      ? { start: filter.dateFrom ?? "", end: filter.dateTo ?? "" }
      : null;

  // A store change of this entity (edit, create, sync) gives a new `entity`
  // identity, which re-reads the page and the balances.
  const registry = useDdsRegistry({ entity, filter, page, pageSize });
  const { columns, catalogs } = registry;
  const lines = useMemo(() => ddsRegistryLines(registry.rows), [registry.rows]);
  const splitArticles = catalogs.articles.filter(
    (article) => !article.isTransfer,
  );
  // The safes of the chosen wallet; all of them when no wallet is chosen.
  const safesForFilter = useMemo(
    () =>
      criteria.walletId
        ? catalogs.safes.filter((safe) => safe.walletId === criteria.walletId)
        : catalogs.safes,
    [catalogs.safes, criteria.walletId],
  );
  const canSplit = canCreate && canUpdate && splitArticles.length > 0;
  // A split is made from a level above the record's own; a role without a
  // level splits any.
  const canSplitRow = (row: DdsRegistryRow) =>
    canSplit && ddsCanReplace(viewerLevel, row);
  const walletBalances = useDdsWalletBalances({
    entity,
    walletId: criteria.walletId,
    legalId: criteria.legalId,
    dateFrom: criteria.dateFrom,
    dateTo: criteria.dateTo,
  });
  const balanceTable = useMemo(
    () => buildDdsBalanceTable(walletBalances.balances),
    [walletBalances.balances],
  );

  const copyRecord = async (recordId: string) => {
    try {
      const record = await getEntityRecordById(entity, recordId);
      if (!record) {
        toast.error("Операция не найдена");
        return;
      }
      // A copy is a working operation: it never starts in the archive.
      const values = { ...record.values };
      if (operationFields?.archived) delete values[operationFields.archived];
      await addEntityRecord(entity.id, values);
      toast.success("Копия операции создана");
    } catch (error) {
      notifyError("Не удалось скопировать операцию", error);
    }
  };

  /**
   * «Удалить» is the archive: the operation leaves the journal together
   * with everything linked to it, and returns the same way.
   */
  const setArchived = async (row: DdsRegistryRow, archived: boolean) => {
    const subject = row.transferId ? "перевод" : "операцию";
    try {
      const records = await saveDdsArchive(
        { userId: getCurrentUserRecordId() },
        row.id,
        archived,
      );
      // The server stored the whole linked group — reflect it before anything else.
      for (const record of records) {
        appendEntityRecord(entity.id, record);
      }
      notifyPaymentCalendarDdsChanged();
      toast.success(
        archived
          ? row.transferId
            ? "Перевод архивирован"
            : "Операция архивирована"
          : row.transferId
            ? "Перевод возвращён из архива"
            : "Операция возвращена из архива",
      );
    } catch (error) {
      notifyError(
        archived
          ? `Не удалось архивировать ${subject}`
          : `Не удалось вернуть ${subject} из архива`,
        error,
      );
    }
  };

  /** An archived operation goes for good, with everything linked to it. */
  const purge = async (row: DdsRegistryRow) => {
    try {
      const deleted = await deleteDdsArchive(
        { userId: getCurrentUserRecordId() },
        row.id,
      );
      removeEntityRecordsLocal(deleted.map((record) => record.id));
      notifyPaymentCalendarDdsChanged();
      toast.success(row.transferId ? "Перевод удалён" : "Операция удалена");
    } catch (error) {
      notifyError("Не удалось удалить операцию", error);
    }
  };

  /** The parts go, the source operation returns. */
  const unsplit = async (sourceId: string) => {
    try {
      const deleted = await deleteDdsSplit(
        { userId: getCurrentUserRecordId() },
        sourceId,
      );
      removeEntityRecordsLocal(deleted.map((record) => record.id));
      notifyPaymentCalendarDdsChanged();
      toast.success("Разбивка отменена — операция вернулась в реестр");
    } catch (error) {
      notifyError("Не удалось отменить разбивку", error);
    }
  };

  /** The correction goes, the record it stood in for returns. */
  const cancelCorrection = async (recordId: string) => {
    try {
      const deleted = await deleteDdsCorrection(
        { userId: getCurrentUserRecordId() },
        recordId,
      );
      removeEntityRecordsLocal(deleted.map((record) => record.id));
      notifyPaymentCalendarDdsChanged();
      toast.success("Исправление отменено");
    } catch (error) {
      notifyError("Не удалось отменить исправление", error);
    }
  };

  const confirmRemoval = async () => {
    if (!pendingDelete) return;
    const { kind, row } = pendingDelete;
    if (kind === "archive") await setArchived(row, true);
    else if (kind === "purge") await purge(row);
    else if (kind === "uncorrect")
      await cancelCorrection(row.correctionId ?? row.id);
    else await unsplit(rowSplitSourceId(row));
  };

  const runExport = async () => {
    setExporting(true);
    try {
      const result = await fetchDdsRegistryExport(
        { userId: getCurrentUserRecordId() },
        filter,
      );
      if (result.rows.length === 0) {
        toast.info("Нет операций для выгрузки");
        return;
      }
      downloadDdsRegistryWorkbook(result.rows, result.columns);
    } catch (error) {
      notifyError("Ошибка выгрузки журнала", error);
    } finally {
      setExporting(false);
    }
  };

  const showEmptyNote = !registry.loading && registry.total === 0;
  // Until the first page and the balances land the register is not drawn —
  // the reading is, instead of an empty table under zero totals.
  const firstLoad = registry.loading || walletBalances.loading;
  const balances = walletBalances.balances;
  const toggleLine = (key: string) =>
    setExpanded((open) => {
      const next = new Set(open);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const removal = pendingDelete
    ? removalCopy(pendingDelete.kind, pendingDelete.row)
    : null;

  /**
   * What the viewer may do with a row, by what stands on the record. A
   * transfer is changed as a whole. A record that was split or corrected is
   * changed through what stands on it — it is listed solely under «Показать
   * исходники». A part of a split is changed through the split it came from.
   * The rest is edited in place or corrected, by the viewer's level. Nothing
   * when there is nothing to do: a version a higher level put in the shade.
   * An archived record is changed after it is returned from the archive;
   * every row leaves by the archive, whatever stands on it.
   */
  const rowActions = (row: DdsRegistryRow): DdsRowAction[] => {
    const edit = ddsRowEdit(viewerLevel, row);
    // The level the split or the correction standing on the record was made
    // at.
    const madeAt = row.replacementLevel ?? row.level;
    // A replacement is undone by the level that made it or a higher one.
    const canUndo = (level: DdsLevel) =>
      canDelete && ddsCanCancel(viewerLevel, level);
    // The editor may not see the versions standing on the record — they go
    // to the archive with the save, so they are told about it.
    const editNotice = ddsInPlaceEditNotice(row);
    const editAction: DdsRowAction | null =
      edit === "edit" && onEditRecord && !row.isArchived
        ? {
            icon: Pencil,
            label: "Редактировать",
            pick: () =>
              onEditRecord(
                row.id,
                editNotice ? () => toast.info(editNotice) : undefined,
              ),
          }
        : null;
    const correctAction: DdsRowAction | null =
      edit === "correct" && onCorrectRecord && !row.isArchived
        ? {
            icon: Pencil,
            label: "Исправить",
            pick: () => onCorrectRecord(row.id),
          }
        : null;
    const resaveAction = (sourceId: string): DdsRowAction => ({
      icon: Split,
      label: "Изменить разбивку",
      pick: () => setSplitTarget(sourceId),
    });
    const unsplitAction: DdsRowAction = {
      icon: Undo2,
      label: "Отменить разбивку",
      pick: () => setPendingDelete({ kind: "unsplit", row }),
      danger: true,
    };
    const uncorrectAction: DdsRowAction = {
      icon: Undo2,
      label: "Отменить исправление",
      pick: () => setPendingDelete({ kind: "uncorrect", row }),
      danger: true,
    };
    // A part is an operation too: it can be split in its turn.
    const splitAction: DdsRowAction | null =
      canSplitRow(row) && !row.isArchived
        ? {
            icon: Split,
            label: "Разбить сумму",
            pick: () => setSplitTarget(row.id),
          }
        : null;

    const actions: DdsRowAction[] = [];
    if (row.transferId) {
      if (edit === "edit" && canUpdate && !row.isArchived) {
        actions.push({
          icon: Pencil,
          label: "Изменить перевод",
          pick: () => setTransferTarget({ linkId: row.transferId }),
        });
      }
    } else if (row.isReplaced) {
      // Listed only under «Показать исходники»: something the viewer is shown
      // stands on the record, or a higher level's version shades it.
      if (row.isSplitSource) {
        if (
          !row.isArchived &&
          canSplit &&
          ddsCanResaveSplit(viewerLevel, madeAt)
        ) {
          actions.push(resaveAction(row.id));
        }
        if (canUndo(madeAt)) actions.push(unsplitAction);
      } else if (row.isCorrected) {
        if (editAction) actions.push(editAction);
        const correctionId = row.correctionId;
        if (correctionId) {
          actions.push({
            icon: Eye,
            label: "Сравнить с исправлением",
            // From the record on screen, not from the next link.
            pick: () =>
              setCompareTarget({ recordId: correctionId, sourceId: row.id }),
          });
        }
        if (canUndo(madeAt)) actions.push(uncorrectAction);
      }
    } else if (row.splitSourceId) {
      // A saved split is changed only by the level that made it.
      if (
        !row.isArchived &&
        canSplit &&
        ddsCanResaveSplit(viewerLevel, row.level)
      ) {
        actions.push(resaveAction(row.splitSourceId));
      }
      if (canUndo(row.level)) actions.push(unsplitAction);
      if (splitAction) actions.push(splitAction);
      if (correctAction) actions.push(correctAction);
    } else {
      if (correctAction) actions.push(correctAction);
      if (editAction) actions.push(editAction);
      if (row.isCorrection) {
        actions.push({
          icon: Eye,
          label: "Сравнить с исходником",
          pick: () => setCompareTarget({ recordId: row.id }),
        });
        if (canUndo(row.level)) actions.push(uncorrectAction);
      }
      if (splitAction) actions.push(splitAction);
      // A correction is not copied: it goes only by cancelling it.
      if (!row.isCorrection) {
        actions.push({
          icon: Copy,
          label: "Копировать",
          pick: () => void copyRecord(row.id),
        });
      }
    }
    // «Удалить» is the archive, for every kind of row: the whole linked
    // group leaves the journal, by a level not below its highest one. An
    // archived group returns the same way and goes for good with the right
    // to delete.
    const groupIsMine = ddsCanArchive(viewerLevel, row.chainLevel);
    if (!row.isArchived) {
      if (columns.archive && canUpdate && groupIsMine) {
        actions.push({
          icon: Trash2,
          label: row.transferId ? "Удалить перевод" : "Удалить",
          pick: () => setPendingDelete({ kind: "archive", row }),
          danger: true,
        });
      }
    } else {
      if (columns.archive && canUpdate && groupIsMine) {
        actions.push({
          icon: ArchiveRestore,
          label: "Восстановить из архива",
          pick: () => void setArchived(row, false),
        });
      }
      if (canDelete && groupIsMine) {
        actions.push({
          icon: Trash2,
          label: "Удалить навсегда",
          pick: () => setPendingDelete({ kind: "purge", row }),
          danger: true,
        });
      }
    }
    return actions;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {firstLoad ? (
        <div className="flex h-9 shrink-0 items-center">
          <Loader label="Загрузка реестра…" />
        </div>
      ) : (
        <>
          {!registry.hasOperations ? (
            <div className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
              Реестр недоступен: на сервере нет функций реестра ДДС. Примените
              миграцию базы данных.
            </div>
          ) : null}

          {/* The block above the journal, as the page laid it out before the
              register: the balances on the left, the filters on the right. */}
          <div className="grid shrink-0 gap-3 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              {balances.wallets.length > 0 ? (
                <section aria-label="Остатки по кошелькам">
                  <DdsWalletSummaryTable
                    compact
                    rows={balanceTable.rows}
                    partRows={balanceTable.partRows}
                    safeRows={balanceTable.safeRows}
                    legalGroups={balanceTable.legalGroups}
                    enablePartBreakdown={columns.walletPart}
                  />
                </section>
              ) : showEmptyNote && balances.hasWallets ? (
                <p className="text-sm text-muted-foreground">
                  Кошельки не найдены: у роли нет доступа к сущности «Кошельки»,
                  либо их отсекают фильтры.
                </p>
              ) : null}
            </div>
            <section
              aria-label="Фильтры"
              className="min-w-0 rounded-xl border border-border bg-card p-3 shadow-xs"
            >
              <h2 className="mb-2 text-sm font-medium tracking-tight text-foreground">
                Фильтры
              </h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2">
                <ClearableFilter
                  label="Период"
                  active={periodValue != null}
                  onClear={() =>
                    patchCriteria({ dateFrom: null, dateTo: null })
                  }
                >
                  <DateRangePicker
                    value={periodValue}
                    onChange={(next) =>
                      patchCriteria({
                        dateFrom: next?.start || null,
                        dateTo: next?.end || null,
                      })
                    }
                    placeholder="Период"
                    aria-label="Период журнала"
                    className={cn("h-8", periodValue && filterClearPadClass)}
                  />
                </ClearableFilter>
                <ClearableFilter
                  label="Сумма с НДС"
                  active={
                    amountDraft.from.length > 0 || amountDraft.to.length > 0
                  }
                  onClear={() => setAmountDraft({ from: "", to: "" })}
                >
                  <div
                    className={cn(
                      "flex items-center gap-1",
                      (amountDraft.from.length > 0 ||
                        amountDraft.to.length > 0) &&
                        filterClearPadClass,
                    )}
                  >
                    <Input
                      value={amountDraft.from}
                      inputMode="decimal"
                      placeholder="от"
                      aria-label="Сумма с НДС от"
                      className={cn(filterControlClass, "px-2")}
                      onChange={(event) =>
                        setAmountDraft((draft) => ({
                          ...draft,
                          from: normalizeEntityDecimalInput(event.target.value),
                        }))
                      }
                    />
                    <span
                      aria-hidden
                      className="shrink-0 text-muted-foreground"
                    >
                      —
                    </span>
                    <Input
                      value={amountDraft.to}
                      inputMode="decimal"
                      placeholder="до"
                      aria-label="Сумма с НДС до"
                      className={cn(filterControlClass, "px-2")}
                      onChange={(event) =>
                        setAmountDraft((draft) => ({
                          ...draft,
                          to: normalizeEntityDecimalInput(event.target.value),
                        }))
                      }
                    />
                  </div>
                </ClearableFilter>
                <DdsFilterSelect
                  className={FILTER_CLASS}
                  label="Движение"
                  value={criteria.movement ?? ALL}
                  options={MOVEMENT_OPTIONS}
                  onChange={onSelect("movement")}
                />
                {catalogs.wallets.length > 0 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Кошелёк"
                    value={criteria.walletId ?? ALL}
                    options={catalogs.wallets}
                    onChange={onSelect("walletId")}
                  />
                ) : null}
                {columns.safe && safesForFilter.length > 0 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Сейф"
                    value={criteria.safeId ?? ALL}
                    options={safesForFilter}
                    onChange={onSelect("safeId")}
                  />
                ) : null}
                <DdsFilterSelect
                  className={FILTER_CLASS}
                  label="Статья"
                  value={criteria.articleId ?? ALL}
                  options={catalogs.articles}
                  onChange={onSelect("articleId")}
                />
                {catalogs.legalEntities.length > 1 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Юрлицо"
                    value={criteria.legalId ?? ALL}
                    options={catalogs.legalEntities}
                    onChange={onSelect("legalId")}
                  />
                ) : null}
                {columns.counterparty && catalogs.counterparties.length > 0 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Контрагент"
                    value={criteria.counterpartyId ?? ALL}
                    options={catalogs.counterparties}
                    onChange={onSelect("counterpartyId")}
                  />
                ) : null}
                {columns.project && catalogs.projects.length > 0 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Проект"
                    value={criteria.projectId ?? ALL}
                    options={catalogs.projects}
                    onChange={onSelect("projectId")}
                  />
                ) : null}
                {catalogs.statuses.length > 0 ? (
                  <DdsFilterSelect
                    className={FILTER_CLASS}
                    label="Статус"
                    value={criteria.statusId ?? ALL}
                    options={catalogs.statuses}
                    onChange={onSelect("statusId")}
                  />
                ) : null}
              </div>
            </section>
          </div>

          {/* The search and what follows it work on the list below alone. */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <ClearableFilter
              label="Поиск"
              active={searchDraft.length > 0}
              onClear={() => setSearchDraft("")}
              className="min-w-[14rem] flex-1"
            >
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={searchDraft}
                placeholder="Поиск: название, статья, контрагент, кошелёк, сумма…"
                aria-label="Поиск по операциям"
                onChange={(event) => setSearchDraft(event.target.value)}
                className={cn(
                  filterControlClass,
                  "pl-8 shadow-xs",
                  searchDraft && filterClearPadClass,
                )}
              />
            </ClearableFilter>
            <TotalsStrip totals={registry.totals} />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {columns.archive ? (
                <ToggleFilter
                  label="Архив"
                  checked={criteria.includeArchived}
                  onChange={(includeArchived) =>
                    patchCriteria({ includeArchived })
                  }
                />
              ) : null}
              <ToggleFilter
                label="Показать исходники"
                checked={criteria.includeReplacedSources}
                onChange={(includeReplacedSources) =>
                  patchCriteria({ includeReplacedSources })
                }
              />
            </div>
            <div className="ml-auto flex items-center gap-2">
              {columns.transfers && canCreate ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setTransferTarget({ linkId: null })}
                >
                  <ArrowLeftRight data-icon="inline-start" aria-hidden />
                  Перевод
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void runExport()}
                disabled={exporting}
              >
                <Download data-icon="inline-start" aria-hidden />
                {exporting ? "Выгрузка…" : "Экспорт"}
              </Button>
            </div>
          </div>
        </>
      )}

      {/* One scroll for both directions, with the column headers kept on top. */}
      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs [scrollbar-gutter:stable]">
        <DdsRegisterTable
          entity={entity}
          lines={lines}
          columns={columns}
          loading={registry.loading}
          expanded={expanded}
          onToggle={toggleLine}
          rowActions={rowActions}
        />
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title={removal?.title ?? ""}
        description={
          pendingDelete && removal
            ? `${pendingDelete.row.transferId ? "Перевод" : "Операция"} от ${entryDateLabel(pendingDelete.row.entryDate)}. ${removal.description}`
            : ""
        }
        confirmLabel={removal?.confirmLabel}
        onConfirm={confirmRemoval}
      />

      {transferTarget ? (
        <TransferDialog
          entity={entity}
          open
          onOpenChange={(open) => {
            if (!open) setTransferTarget(null);
          }}
          linkId={transferTarget.linkId}
        />
      ) : null}
      {splitTarget ? (
        <SplitDialog
          entity={entity}
          open
          onOpenChange={(open) => {
            if (!open) setSplitTarget(null);
          }}
          sourceId={splitTarget}
        />
      ) : null}
      {compareTarget ? (
        <CorrectionCompareDialog
          recordId={compareTarget.recordId}
          sourceId={compareTarget.sourceId}
          columns={columns}
          onClose={() => setCompareTarget(null)}
        />
      ) : null}

      {!firstLoad ? (
        <TablePagination
          page={page}
          pageSize={pageSize}
          pageSizes={PAGE_SIZES}
          total={registry.total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      ) : null}
    </div>
  );
}

/** A boolean filter of the row list (archive, split sources). */
function ToggleFilter({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
      {label}
    </label>
  );
}

/** Turnover of the whole filtered set: Приход / Расход / Сальдо. */
function TotalsStrip({ totals }: { totals: DdsRegistryTotals }) {
  const cells = [
    {
      label: "Приход",
      value: formatMoney(totals.income),
      tone: DDS_INCOME_AMOUNT_CLASS,
    },
    {
      label: "Расход",
      value: formatMoney(-totals.expense),
      tone: DDS_EXPENSE_AMOUNT_CLASS,
    },
    { label: "Сальдо", value: formatMoney(totals.net), tone: "" },
  ];
  return (
    <dl className="grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs sm:w-fit sm:min-w-[26rem]">
      {cells.map((cell) => (
        <div key={cell.label} className="px-3 py-1.5">
          <dt className="text-[11px] text-muted-foreground">{cell.label}</dt>
          <dd className={cn("text-sm font-semibold tabular-nums", cell.tone)}>
            {cell.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
