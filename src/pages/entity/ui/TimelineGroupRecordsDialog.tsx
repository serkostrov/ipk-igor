import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { Loader } from "@/shared/ui/loader";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { pluralRu } from "@/shared/lib/plural";
import {
  formatRecordFieldValue,
  getEntityRecords,
  getEntityTimelineDates,
  getEntityTimelineSetup,
  resolveRelationRecordLabel,
  useEntityConfig,
  useEntityValueContext,
  type Entity,
  type EntityRecord,
  type EntityTimelineSetup,
  type EntityValueContext,
} from "@/entities/entity";
import { retainVisibleEntityRecords, useCurrentRole } from "@/entities/access";
import {
  EntityBrowseFilters,
  getEntityBrowseFilterFields,
  recordMatchesFilters,
  recordMatchesSearch,
  roleHiddenFieldIds,
  type EntityFiltersState,
} from "./EntityBrowseFilters";
import { EntityRecordDialog } from "./EntityRecordDialog";

const PAGE_SIZES = [10, 25, 50, 100] as const;
type DialogPageSize = (typeof PAGE_SIZES)[number];

/** Stable identity for the loading fallback so renders don't churn. */
const EMPTY_RECORDS_BY_ID = new Map<string, EntityRecord>();

function isDialogPageSize(value: number): value is DialogPageSize {
  return (PAGE_SIZES as readonly number[]).includes(value);
}

type TimelineGroupRecordsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entity: Entity;
  groupLabel: string;
  cellLabel?: string | null;
  /** Wide compact single-line table (Дата · Контрагент · Расшифровка · Сумма). */
  compactTable?: boolean;
  /** Hide the filter bar by default behind a compact «Фильтры» toggle button. */
  filtersCollapsible?: boolean;
} & (
  | {
      recordIds: readonly string[];
      visibleRecords?: readonly EntityRecord[];
      formatAmount?: (record: EntityRecord) => string;
      formatPeriod?: (record: EntityRecord) => string | null;
      formatSubtitle?: (record: EntityRecord) => string | null;
      cellRows?: never;
    }
  | {
      cellRows: readonly TimelineCellRow[];
      recordIds?: never;
      visibleRecords?: never;
      formatAmount?: never;
      formatPeriod?: never;
      formatSubtitle?: never;
    }
);

export type TimelineCellRow = {
  onOpen?: (() => void) | null;
  action?: { label: string; run: () => void };
  record: EntityRecord;
  title: string;
  amount: string | null;
  period: string | null;
  subtitle?: string | null;
};

function buildRowModel(
  entity: Entity,
  record: EntityRecord,
  setup: EntityTimelineSetup | null,
  valueContext: EntityValueContext,
  formatAmount?: (record: EntityRecord) => string,
  formatPeriod?: (record: EntityRecord) => string | null,
  formatSubtitle?: (record: EntityRecord) => string | null,
): TimelineCellRow {
  const title = resolveRelationRecordLabel(entity, record.id) ?? "Без названия";
  const amount = formatAmount
    ? formatAmount(record)
    : setup?.labelField != null
      ? formatRecordFieldValue(valueContext, entity, record, setup.labelField)
      : null;
  const fallbackPeriod = (() => {
    const dates = setup ? getEntityTimelineDates(setup, record) : null;
    if (dates == null) return null;
    return dates.start === dates.end
      ? formatDateDisplay(dates.start)
      : `${formatDateDisplay(dates.start)} — ${formatDateDisplay(dates.end)}`;
  })();
  const period = formatPeriod
    ? (formatPeriod(record) ?? fallbackPeriod)
    : fallbackPeriod;
  const subtitle = formatSubtitle ? formatSubtitle(record) : null;
  return { record, title, amount, period, subtitle };
}

/**
 * Compact list of operations for a timeline group cell.
 * Formats only the current pagination page; filters run on ids in memory.
 */
export function TimelineGroupRecordsDialog({
  open,
  onOpenChange,
  entity,
  recordIds: sourceIds,
  visibleRecords,
  formatAmount,
  formatPeriod,
  formatSubtitle,
  cellRows,
  groupLabel,
  cellLabel,
  compactTable = false,
  filtersCollapsible = false,
}: TimelineGroupRecordsDialogProps) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const setup = useMemo(() => getEntityTimelineSetup(entity), [entity]);
  const hiddenFieldIds = useMemo(
    () => roleHiddenFieldIds(role, entity),
    [entity, role],
  );
  const filterFields = useMemo(
    () => getEntityBrowseFilterFields(entity),
    [entity],
  );

  const suppliedRows = useMemo(
    () => cellRows && new Map(cellRows.map((row) => [row.record.id, row])),
    [cellRows],
  );
  const recordIds = useMemo(
    () => sourceIds ?? cellRows.map((row) => row.record.id),
    [sourceIds, cellRows],
  );

  const [editing, setEditing] = useState<EntityRecord | null>(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<EntityFiltersState>({});
  const [filtersOpen, setFiltersOpen] = useState(!filtersCollapsible);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<DialogPageSize>(
    compactTable ? 25 : 10,
  );
  const sessionKey = `${open ? "1" : "0"}|${recordIds.length}|${groupLabel}|${cellLabel ?? ""}`;
  const [activeSessionKey, setActiveSessionKey] = useState(sessionKey);
  if (activeSessionKey !== sessionKey) {
    setActiveSessionKey(sessionKey);
    setSearch("");
    setFilters({});
    setFiltersOpen(!filtersCollapsible);
    setPage(1);
    setEditing(null);
  }

  const recordsByIdValue = useAsyncValue(async () => {
    if (!open || suppliedRows) return EMPTY_RECORDS_BY_ID;
    const records =
      visibleRecords ??
      (await retainVisibleEntityRecords(
        entity,
        await getEntityRecords(entity),
      ));
    const requestedIds = new Set(sourceIds);
    const map = new Map<string, EntityRecord>();
    for (const record of records) {
      if (requestedIds.has(record.id)) map.set(record.id, record);
    }
    return map;
  }, [entity, open, sourceIds, suppliedRows, visibleRecords]);
  // Calendar rows are already scoped by the caller and include virtual plans.
  const recordsById = useMemo(() => {
    if (suppliedRows) {
      return new Map(Array.from(suppliedRows, ([id, row]) => [id, row.record]));
    }
    return recordsByIdValue.status === "ready"
      ? recordsByIdValue.value
      : EMPTY_RECORDS_BY_ID;
  }, [suppliedRows, recordsByIdValue]);

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);
  const paginationResetKey = `${search}|${filtersKey}|${pageSize}`;
  const [activePaginationKey, setActivePaginationKey] =
    useState(paginationResetKey);
  let effectivePage = page;
  if (activePaginationKey !== paginationResetKey) {
    setActivePaginationKey(paginationResetKey);
    setPage(1);
    effectivePage = 1;
  }

  const filteredIds = useMemo(() => {
    const visibleIds = recordIds.filter((id) => recordsById.has(id));
    const hasSearch = search.trim().length > 0;
    const hasFilters = Object.keys(filters).length > 0;
    if (!hasSearch && !hasFilters) return visibleIds;

    const next: string[] = [];
    for (const id of visibleIds) {
      const record = recordsById.get(id);
      if (!record) continue;
      if (
        !recordMatchesSearch(
          valueContext,
          entity,
          record,
          search,
          hiddenFieldIds,
        )
      )
        continue;
      if (
        !recordMatchesFilters(
          valueContext,
          entity,
          record,
          filterFields,
          filters,
        )
      ) {
        continue;
      }
      next.push(id);
    }
    return next;
  }, [
    entity,
    filterFields,
    filters,
    hiddenFieldIds,
    recordIds,
    recordsById,
    search,
    valueContext,
  ]);

  const sourceCount = recordIds.filter((id) => recordsById.has(id)).length;
  const total = filteredIds.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(1, effectivePage), totalPages);
  const from = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const to = Math.min(currentPage * pageSize, total);
  const pageStart = (currentPage - 1) * pageSize;

  const rows = useMemo(() => {
    const pageIds = filteredIds.slice(pageStart, pageStart + pageSize);
    const next: TimelineCellRow[] = [];
    for (const id of pageIds) {
      const supplied = suppliedRows?.get(id);
      if (supplied) {
        next.push(supplied);
        continue;
      }
      const record = recordsById.get(id);
      if (!record) continue;
      next.push(
        buildRowModel(
          entity,
          record,
          setup,
          valueContext,
          formatAmount,
          formatPeriod,
          formatSubtitle,
        ),
      );
    }
    return next;
  }, [
    entity,
    filteredIds,
    formatAmount,
    formatPeriod,
    formatSubtitle,
    pageSize,
    pageStart,
    recordsById,
    setup,
    suppliedRows,
    valueContext,
  ]);

  const activeFilterCount =
    Object.keys(filters).length + (search.trim().length > 0 ? 1 : 0);
  const showFilters = !filtersCollapsible || filtersOpen;

  const filteredLabel =
    total === sourceCount
      ? `${sourceCount} ${pluralRu(sourceCount, "запись", "записи", "записей")}`
      : `${total} ${pluralRu(total, "запись", "записи", "записей")} из ${sourceCount}`;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
          onOpenChange(next);
        }}
      >
        <DialogContent
          className={cn(
            "flex h-[min(92vh,56rem)] w-full min-w-[min(100%,22rem)] flex-col gap-2.5 overflow-hidden",
            compactTable
              ? "max-w-[min(94vw,56rem)] sm:max-w-[min(94vw,56rem)]"
              : "max-w-[min(92vw,32rem)] sm:max-w-[min(92vw,32rem)]",
          )}
        >
          <DialogHeader className="shrink-0 gap-1 pr-7">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <DialogTitle className="truncate">{groupLabel}</DialogTitle>
                <DialogDescription className="mt-0.5 truncate">
                  {cellLabel
                    ? `${cellLabel} · ${filteredLabel}`
                    : filteredLabel}
                </DialogDescription>
              </div>
              {filtersCollapsible ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-expanded={filtersOpen}
                  className={cn(
                    "h-7 shrink-0 gap-1.5 px-2.5 text-xs font-normal",
                    (filtersOpen || activeFilterCount > 0) &&
                      "border-primary/40 text-primary",
                  )}
                  onClick={() => setFiltersOpen((prev) => !prev)}
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden />
                  Фильтры
                  {activeFilterCount > 0 ? (
                    <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-medium tabular-nums text-primary">
                      {activeFilterCount}
                    </span>
                  ) : null}
                </Button>
              ) : null}
            </div>
          </DialogHeader>

          {showFilters ? (
            <div className="shrink-0">
              <EntityBrowseFilters
                entity={entity}
                fields={filterFields}
                entities={entities}
                scopeRecords={recordIds
                  .map((id) => recordsById.get(id))
                  .filter((record): record is EntityRecord => record != null)}
                search={search}
                onSearchChange={setSearch}
                filters={filters}
                onFiltersChange={setFilters}
                compact
                searchId="timeline-group-records-search"
              />
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border">
            <div className="min-h-0 flex-1 overflow-y-auto">
              {!suppliedRows && recordsByIdValue.status === "loading" ? (
                <Loader block label="Загрузка…" />
              ) : rows.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  {sourceCount === 0
                    ? "Нет записей за этот период"
                    : "Ничего не найдено"}
                </p>
              ) : compactTable ? (
                <div className="min-w-[36rem]">
                  <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-muted/60 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground backdrop-blur-xs">
                    <span className="w-[5.25rem] shrink-0">Дата</span>
                    <span className="w-[12rem] shrink-0 sm:w-[14rem]">
                      Контрагент
                    </span>
                    <span className="min-w-0 flex-1">Расшифровка</span>
                    <span className="w-[7rem] shrink-0 text-right">Сумма</span>
                  </div>
                  <ul className="divide-y divide-border">
                    {rows.map(
                      ({
                        record,
                        title,
                        amount,
                        period,
                        subtitle,
                        onOpen,
                        action,
                      }) => (
                        <li key={record.id} className="flex items-center">
                          <button
                            type="button"
                            className="flex w-full min-w-0 items-center gap-3 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/50"
                            disabled={onOpen === null}
                            onClick={onOpen ?? (() => setEditing(record))}
                          >
                            <span className="w-[5.25rem] shrink-0 tabular-nums text-muted-foreground">
                              {period ?? "—"}
                            </span>
                            <span
                              className={cn(
                                "w-[12rem] shrink-0 truncate sm:w-[14rem]",
                                subtitle
                                  ? "text-foreground"
                                  : "text-muted-foreground/70",
                              )}
                              title={subtitle ?? undefined}
                            >
                              {subtitle ?? "—"}
                            </span>
                            <span
                              className="min-w-0 flex-1 truncate text-foreground"
                              title={title}
                            >
                              {title}
                            </span>
                            <span className="w-[7rem] shrink-0 text-right font-medium tabular-nums text-foreground">
                              {amount && amount !== "—" ? amount : "—"}
                            </span>
                          </button>
                          {action && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="mr-2 h-6 px-2 text-[11px]"
                              onClick={action.run}
                            >
                              {action.label}
                            </Button>
                          )}
                        </li>
                      ),
                    )}
                  </ul>
                </div>
              ) : (
                <ul className="divide-y divide-border">
                  {rows.map(
                    ({
                      record,
                      title,
                      amount,
                      period,
                      subtitle,
                      onOpen,
                      action,
                    }) => (
                      <li key={record.id} className="flex items-center">
                        <button
                          type="button"
                          className={cn(
                            "flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50",
                          )}
                          disabled={onOpen === null}
                          onClick={onOpen ?? (() => setEditing(record))}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium leading-none text-foreground">
                              {title}
                            </span>
                            {period || subtitle ? (
                              <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] leading-none text-muted-foreground">
                                {period ? (
                                  <span className="shrink-0 tabular-nums">
                                    {period}
                                  </span>
                                ) : null}
                                {period && subtitle ? (
                                  <span className="shrink-0" aria-hidden>
                                    ·
                                  </span>
                                ) : null}
                                {subtitle ? (
                                  <span
                                    className="min-w-0 truncate"
                                    title={subtitle}
                                  >
                                    {subtitle}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                          {amount && amount !== "—" ? (
                            <span className="shrink-0 text-sm font-medium tabular-nums text-foreground">
                              {amount}
                            </span>
                          ) : null}
                        </button>
                        {action && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="mr-2.5"
                            onClick={action.run}
                          >
                            {action.label}
                          </Button>
                        )}
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>

            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/50 px-2.5">
              <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="shrink-0">На стр.</span>
                <Select
                  value={String(pageSize)}
                  onValueChange={(next) => {
                    const size = Number(next);
                    if (isDialogPageSize(size)) setPageSize(size);
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="h-7 w-[3.25rem] px-1.5 text-[11px]"
                    aria-label="Записей на странице"
                  >
                    <SelectValue>{pageSize}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_SIZES.map((size) => (
                      <SelectItem key={size} value={String(size)}>
                        {size}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="truncate tabular-nums">
                  {total === 0 ? "0" : `${from}–${to}`} из {total}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="size-7"
                  disabled={currentPage <= 1}
                  aria-label="Предыдущая страница"
                  onClick={() => setPage(currentPage - 1)}
                >
                  <ChevronLeft className="size-3.5" />
                </Button>
                <span className="min-w-[2.5rem] text-center text-[11px] tabular-nums text-muted-foreground">
                  {currentPage}/{totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="size-7"
                  disabled={currentPage >= totalPages}
                  aria-label="Следующая страница"
                  onClick={() => setPage(currentPage + 1)}
                >
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <EntityRecordDialog
        open={editing != null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
        entity={entity}
        record={editing}
      />
    </>
  );
}
