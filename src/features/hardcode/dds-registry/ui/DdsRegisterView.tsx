/**
 * Table view of the DDS operations entity page. The page keeps its generic
 * chrome (header, create / edit dialogs, entity access); this view adds the
 * register itself: the wallet balances and the filters above the journal,
 * the search with the turnover totals, the server-paged table
 * (`DdsRegisterTable`), transfers and splits between operations, and the
 * XLSX export. Every figure comes from the `dds_registry_*` RPCs — the view
 * never reads client-loaded records.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArchiveRestore,
  ArrowLeftRight,
  Copy,
  Download,
  Eye,
  Pencil,
  RefreshCw,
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
  erRecordsByIds,
  getCurrentUserRecordId,
  invalidateErEntityRecords,
  isEntityAutoNumberField,
  normalizeEntityDecimalInput,
  type Entity,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Alert } from "@/shared/ui/alert";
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
import { DdsMultiFilterSelect } from "../../dds/ui/DdsFilterSelect";
import { DdsWalletSummaryTable } from "../../dds/wallet-summary/ui";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { notifyPaymentCalendarDdsChanged } from "../../payment-calendar";
import { formatMoney } from "../../finance-dashboards/lib/format";
import {
  deleteDdsArchive,
  deleteDdsCorrection,
  deleteDdsSplit,
  fetchDdsRegistryExport,
  moveDdsOperation,
  saveDdsArchive,
} from "../api/registry-api";
import { useDdsRegistry } from "../lib/use-dds-registry";
import { useDdsWalletBalances } from "../lib/use-dds-balances";
import { buildDdsBalanceTable } from "../model/balances";
import {
  ddsRegisterColumnOptions,
  visibleDdsRegisterColumnKeys,
  type DdsRegisterColumnOption,
} from "../model/columns";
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
  type DdsRegistryDateSort,
  type DdsRegistryFilter,
  type DdsRegistryOption,
  type DdsRegistryRow,
  type DdsRegistryTotals,
} from "../model/types";
import { downloadDdsRegistryWorkbook } from "./registry-export";
import { DdsRegisterTable, type DdsMoveLineInput } from "./DdsRegisterTable";
import type { DdsRowAction } from "./RegistryRowCells";
import { CorrectionCompareDialog } from "./CorrectionCompareDialog";
import { SplitDialog } from "./SplitDialog";
import { TransferDialog } from "./TransferDialog";

const PAGE_SIZES = [25, 50, 100, 200] as const;
const REGISTRY_STATE_STORAGE_KEY = "dds-registry:state:v1";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A filter fills its cell of the filters panel. */
const FILTER_CLASS = "w-full";
/** Search is answered by the server — wait for a pause in typing first. */
const SEARCH_DEBOUNCE_MS = 300;

type PersistedRegistryState = {
  criteria: DdsRegistryFilter;
  search: string;
  pageSize: number;
  dateSort: DdsRegistryDateSort | null;
};

function defaultPersistedState(): PersistedRegistryState {
  return {
    criteria: blankDdsRegistryFilter(),
    search: "",
    pageSize: 50,
    dateSort: null,
  };
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string =>
          typeof item === "string" && item.trim() !== "",
      ),
    ),
  ];
}

function parsePersistedRegistryState(
  value: unknown,
): PersistedRegistryState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Record<keyof PersistedRegistryState, unknown>>;
  const rawCriteria = (raw.criteria ?? {}) as Partial<
    Record<keyof DdsRegistryFilter, unknown>
  >;
  const parseDate = (input: unknown) =>
    typeof input === "string" && ISO_DATE.test(input) ? input : null;
  const parseText = (input: unknown) =>
    typeof input === "string" && input.trim() !== "" ? input.trim() : null;
  const rawMovements = parseStringArray(rawCriteria.movements).filter(
    (item): item is "Поступление" | "Выбытие" =>
      item === "Поступление" || item === "Выбытие",
  );
  const pageSize =
    typeof raw.pageSize === "number" &&
    (PAGE_SIZES as readonly number[]).includes(raw.pageSize)
      ? raw.pageSize
      : 50;

  return {
    criteria: {
      dateFrom: parseDate(rawCriteria.dateFrom),
      dateTo: parseDate(rawCriteria.dateTo),
      walletIds: parseStringArray(rawCriteria.walletIds),
      articleIds: parseStringArray(rawCriteria.articleIds),
      legalIds: parseStringArray(rawCriteria.legalIds),
      projectIds: parseStringArray(rawCriteria.projectIds),
      movements: rawMovements,
      statusIds: parseStringArray(rawCriteria.statusIds),
      safeIds: parseStringArray(rawCriteria.safeIds),
      counterpartyIds: parseStringArray(rawCriteria.counterpartyIds),
      amountWithVatFrom: parseText(rawCriteria.amountWithVatFrom),
      amountWithVatTo: parseText(rawCriteria.amountWithVatTo),
      search: null,
      includeArchived: rawCriteria.includeArchived === true,
      includeReplacedSources: rawCriteria.includeReplacedSources === true,
    },
    search: typeof raw.search === "string" ? raw.search : "",
    pageSize,
    dateSort:
      raw.dateSort === "asc" || raw.dateSort === "desc" ? raw.dateSort : null,
  };
}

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

type MultiFilterKey =
  | "walletIds"
  | "safeIds"
  | "articleIds"
  | "legalIds"
  | "counterpartyIds"
  | "projectIds"
  | "statusIds";

const MOVEMENT_OPTIONS: DdsRegistryOption[] = [
  { id: "Поступление", name: "Поступление" },
  { id: "Выбытие", name: "Выбытие" },
];

function entryDateLabel(value: string | null): string {
  return value ? formatDateDisplay(value) : "—";
}

export type DdsRegisterViewProps = {
  entity: Entity;
  hiddenColumnIds: ReadonlySet<string>;
  renderColumnMenu: (
    options: readonly DdsRegisterColumnOption[],
    loading: boolean,
  ) => ReactNode;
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
  /**
   * Open the create dialog prefilled with a copy of an operation: nothing is
   * saved until the dialog is.
   */
  onCopyRecord?: (values: Record<string, string>) => void;
};

export function DdsRegisterView({
  entity,
  hiddenColumnIds,
  renderColumnMenu,
  onEditRecord,
  onCorrectRecord,
  onCopyRecord,
}: DdsRegisterViewProps) {
  const [persisted, setPersisted] =
    useLocalStorageState<PersistedRegistryState>(
      REGISTRY_STATE_STORAGE_KEY,
      parsePersistedRegistryState,
      defaultPersistedState(),
    );
  const criteria = persisted.criteria;
  const searchQuery = persisted.search;
  const pageSize = persisted.pageSize;
  const dateSort = persisted.dateSort;

  const [searchDraft, setSearchDraft] = useState(persisted.search);
  /** The typed-but-not-applied exact value of «Сумма с НДС». */
  const [amountDraft, setAmountDraft] = useState(
    persisted.criteria.amountWithVatFrom ??
      persisted.criteria.amountWithVatTo ??
      "",
  );
  const [page, setPage] = useState(1);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [reorderMode, setReorderMode] = useState(false);
  const [moving, setMoving] = useState(false);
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
  // A failed settings read degrades to the unbound state (like the report),
  // it never falls out of React.
  const settings =
    settingsQuery.status === "ready" ? settingsQuery.value : null;
  const operationFields = useMemo(
    () => (settings ? ddsOperationFields(settings.operations) : null),
    [settings],
  );

  // Any filter change resets to the first page.
  const patchCriteria = (patch: Partial<DdsRegistryFilter>) => {
    setPersisted((prev) => ({
      ...prev,
      criteria: { ...prev.criteria, ...patch },
    }));
    setPage(1);
  };
  const onMultiSelect = (key: MultiFilterKey) => (next: string[]) =>
    patchCriteria({ [key]: next });

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const next = searchDraft.trim();
      setPersisted((prev) => {
        if (prev.search === next) return prev;
        setPage(1);
        return { ...prev, search: next };
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [searchDraft, setPersisted]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const amount = amountDraft || null;
      setPersisted((prev) => {
        if (
          prev.criteria.amountWithVatFrom === amount &&
          prev.criteria.amountWithVatTo === amount
        ) {
          return prev;
        }
        setPage(1);
        return {
          ...prev,
          criteria: {
            ...prev.criteria,
            amountWithVatFrom: amount,
            amountWithVatTo: amount,
          },
        };
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [amountDraft, setPersisted]);

  const filter = useMemo<DdsRegistryFilter>(
    () => ({ ...criteria, search: searchQuery || null }),
    [criteria, searchQuery],
  );
  const periodValue =
    filter.dateFrom || filter.dateTo
      ? { start: filter.dateFrom ?? "", end: filter.dateTo ?? "" }
      : null;

  // A change of a bound record re-reads the page and the balances.
  const registry = useDdsRegistry({ filter, page, pageSize, dateSort });
  const { columns, catalogs } = registry;
  const sortPending = registry.displayedDateSort !== dateSort;
  const columnOptions = ddsRegisterColumnOptions(
    entity,
    role,
    settings?.operations ?? null,
    columns,
  );
  const visibleColumnKeys = visibleDdsRegisterColumnKeys(
    columnOptions,
    hiddenColumnIds,
  );
  const lines = useMemo(() => ddsRegistryLines(registry.rows), [registry.rows]);
  const splitArticles = catalogs.articles.filter(
    (article) => !article.isTransfer,
  );
  const walletsForFilter = useMemo(() => {
    if (criteria.legalIds.length === 0) return catalogs.wallets;
    const legalSet = new Set(criteria.legalIds);
    return catalogs.wallets.filter(
      (wallet) =>
        wallet.legalEntityId != null && legalSet.has(wallet.legalEntityId),
    );
  }, [catalogs.wallets, criteria.legalIds]);
  // The safes of the chosen wallets; all of them when no wallet is chosen.
  const safesForFilter = useMemo(() => {
    if (criteria.walletIds.length === 0) return catalogs.safes;
    const walletSet = new Set(criteria.walletIds);
    return catalogs.safes.filter(
      (safe) => safe.walletId != null && walletSet.has(safe.walletId),
    );
  }, [catalogs.safes, criteria.walletIds]);
  const canSplit = canCreate && canUpdate && splitArticles.length > 0;
  // A split is made from a level above the record's own; a role without a
  // level splits any.
  const canSplitRow = (row: DdsRegistryRow) =>
    canSplit && ddsCanReplace(viewerLevel, row);
  const walletBalances = useDdsWalletBalances({
    walletIds: criteria.walletIds,
    legalIds: criteria.legalIds,
    dateFrom: criteria.dateFrom,
    dateTo: criteria.dateTo,
  });
  const balanceTable = useMemo(
    () => buildDdsBalanceTable(walletBalances.balances),
    [walletBalances.balances],
  );

  const copyRecord = async (recordId: string) => {
    if (!onCopyRecord) return;
    try {
      // The stored values of every field, read on the server.
      const { records } = await erRecordsByIds([recordId], {
        fieldIds: entity.fields.map((field) => field.id),
      });
      const record = records[0];
      if (!record) {
        toast.error("Операция не найдена");
        return;
      }
      // A copy is a working operation: it never starts in the archive, and
      // the database gives it its own number on save.
      const values = { ...record.values };
      if (operationFields?.archived) delete values[operationFields.archived];
      for (const field of entity.fields) {
        if (isEntityAutoNumberField(field)) delete values[field.id];
      }
      onCopyRecord(values);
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
      // The server stored the whole linked group: re-read what shows it.
      invalidateErEntityRecords(
        entity.id,
        records.map((record) => record.id),
      );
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
      invalidateErEntityRecords(
        entity.id,
        deleted.map((record) => record.id),
      );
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
      invalidateErEntityRecords(
        entity.id,
        deleted.map((record) => record.id),
      );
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
      invalidateErEntityRecords(
        entity.id,
        deleted.map((record) => record.id),
      );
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

  const handleMoveLine = async (input: DdsMoveLineInput) => {
    setMoving(true);
    try {
      await moveDdsOperation({ userId: getCurrentUserRecordId() }, input);
      registry.reload();
    } catch (error) {
      notifyError("Не удалось изменить порядок операций", error);
    } finally {
      setMoving(false);
    }
  };

  function toggleDateSort() {
    setReorderMode(false);
    setPersisted((prev) => ({
      ...prev,
      dateSort:
        prev.dateSort === "asc"
          ? "desc"
          : prev.dateSort === "desc"
            ? null
            : "asc",
    }));
    setPage(1);
  }

  function toggleReorder(enabled: boolean) {
    setReorderMode(enabled);
    if (enabled && dateSort) {
      setPersisted((prev) => ({ ...prev, dateSort: null }));
      setPage(1);
    }
  }

  const runExport = async () => {
    setExporting(true);
    try {
      const result = await fetchDdsRegistryExport(
        { userId: getCurrentUserRecordId() },
        filter,
        dateSort,
      );
      if (result.rows.length === 0) {
        toast.info("Нет операций для выгрузки");
        return;
      }
      downloadDdsRegistryWorkbook(result.rows, visibleColumnKeys);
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
      if (!row.isCorrection && onCopyRecord) {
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
      {renderColumnMenu(
        columnOptions,
        registry.loading || settingsQuery.status === "loading",
      )}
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
          <div className="grid shrink-0 items-stretch gap-3 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="flex h-full min-w-0 flex-col">
              {balances.wallets.length > 0 ? (
                <section
                  aria-label="Остатки по кошелькам"
                  className="flex h-full min-h-0 min-w-0 flex-col"
                >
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
              className="h-full min-w-0 rounded-xl border border-border bg-card p-3 shadow-xs"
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
                  active={amountDraft.length > 0}
                  onClear={() => setAmountDraft("")}
                >
                  <Input
                    value={amountDraft}
                    inputMode="decimal"
                    placeholder="Сумма с НДС"
                    aria-label="Сумма с НДС"
                    className={cn(
                      filterControlClass,
                      "px-2.5",
                      amountDraft.length > 0 && filterClearPadClass,
                    )}
                    onChange={(event) =>
                      setAmountDraft(
                        normalizeEntityDecimalInput(event.target.value),
                      )
                    }
                  />
                </ClearableFilter>
                <DdsMultiFilterSelect
                  className={FILTER_CLASS}
                  label="Движение"
                  values={criteria.movements}
                  options={MOVEMENT_OPTIONS}
                  onChange={(next) =>
                    patchCriteria({
                      movements: next.filter(
                        (item): item is "Поступление" | "Выбытие" =>
                          item === "Поступление" || item === "Выбытие",
                      ),
                    })
                  }
                />
                {catalogs.wallets.length > 0 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Кошелёк"
                    values={criteria.walletIds}
                    options={walletsForFilter}
                    onChange={onMultiSelect("walletIds")}
                  />
                ) : null}
                {columns.safe && safesForFilter.length > 0 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Сейф"
                    values={criteria.safeIds}
                    options={safesForFilter}
                    onChange={onMultiSelect("safeIds")}
                  />
                ) : null}
                <DdsMultiFilterSelect
                  className={FILTER_CLASS}
                  label="Статья"
                  values={criteria.articleIds}
                  options={catalogs.articles}
                  onChange={onMultiSelect("articleIds")}
                />
                {catalogs.legalEntities.length > 1 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Юрлицо"
                    values={criteria.legalIds}
                    options={catalogs.legalEntities}
                    onChange={onMultiSelect("legalIds")}
                  />
                ) : null}
                {columns.counterparty && catalogs.counterparties.length > 0 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Контрагент"
                    values={criteria.counterpartyIds}
                    options={catalogs.counterparties}
                    onChange={onMultiSelect("counterpartyIds")}
                  />
                ) : null}
                {columns.project && catalogs.projects.length > 0 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Проект"
                    values={criteria.projectIds}
                    options={catalogs.projects}
                    onChange={onMultiSelect("projectIds")}
                  />
                ) : null}
                {catalogs.statuses.length > 0 ? (
                  <DdsMultiFilterSelect
                    className={FILTER_CLASS}
                    label="Статус"
                    values={criteria.statusIds}
                    options={catalogs.statuses}
                    onChange={onMultiSelect("statusIds")}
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
              className="min-w-[9rem] flex-1"
            >
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={searchDraft}
                placeholder="Поиск по операциям…"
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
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
                label="Исходники"
                checked={criteria.includeReplacedSources}
                onChange={(includeReplacedSources) =>
                  patchCriteria({ includeReplacedSources })
                }
              />
              {canUpdate ? (
                <ToggleFilter
                  label="Порядок"
                  checked={reorderMode}
                  onChange={toggleReorder}
                  disabled={moving}
                />
              ) : null}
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

      {/* A failed read stays as an alert with a retry — the page itself keeps
          working, like in the DDS report. */}
      {registry.error != null ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <div className="flex flex-col items-center gap-3 p-6">
            <Alert title="Не удалось загрузить журнал ДДС.">
              Попробуйте ещё раз — если ошибка повторяется, загляните в
              «Подробнее» в уведомлении.
            </Alert>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={registry.reload}
            >
              <RefreshCw className="size-3.5" />
              Повторить
            </Button>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs [scrollbar-gutter:stable]">
          <DdsRegisterTable
            lines={lines}
            columns={columns}
            visibleColumnKeys={visibleColumnKeys}
            dateSort={registry.displayedDateSort}
            onToggleDateSort={toggleDateSort}
            sorting={sortPending}
            loading={registry.loading}
            expanded={expanded}
            onToggle={toggleLine}
            selectedKey={selectedKey}
            onSelect={setSelectedKey}
            onMoveLine={
              canUpdate && reorderMode && !sortPending
                ? (input) => void handleMoveLine(input)
                : undefined
            }
            prevRecordId={registry.prevRecordId}
            nextRecordId={registry.nextRecordId}
            moving={moving}
            rowActions={rowActions}
          />
        </div>
      )}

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
            setPersisted((prev) => ({ ...prev, pageSize: size }));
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
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        aria-label={label}
        disabled={disabled}
      />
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
    <dl className="grid grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs sm:w-fit sm:min-w-[20rem]">
      {cells.map((cell) => (
        <div key={cell.label} className="px-2.5 py-1.5">
          <dt className="text-[11px] text-muted-foreground">{cell.label}</dt>
          <dd className={cn("text-sm font-semibold tabular-nums", cell.tone)}>
            {cell.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
