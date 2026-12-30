import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  buildEntityAggregateRows,
  buildEntityCashFlowRows,
  formatEntityDecimalTotal,
  getEntityFieldDisplayName,
  getEntityPagePanel,
  hasEntityPageLayout,
  useEntityConfig,
  type Entity,
  type EntityAggregateRow,
  type EntityCashFlowPeriod,
  type EntityPageAggregatePanel,
  type EntityPageFiltersPanel,
  type EntityPagePanel,
  type EntityRecord,
  type EntityValueContext,
  type ErLabels,
} from "@/entities/entity";
import { EntityKanbanView } from "./EntityKanbanView";
import { cn } from "@/shared/lib/cn";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { useCurrentRole, useDisplayValueContext } from "@/entities/access";
import {
  applyHiddenBrowseFilterFields,
  EntityBrowseFilters,
  entityBrowseFilterStorageKeys,
  getEntityBrowseFilterFields,
  isEntityFilterActive,
  recordMatchesFilters,
  recordMatchesSearch,
  roleHiddenFieldIds,
  usePersistedEntityBrowseFilters,
  type EntityFiltersState,
} from "./EntityBrowseFilters";
import { EntityTableView } from "./EntityTableView";
import { ServerPageLimitPlate } from "./ServerPageLimitPlate";

function cashFlowPeriodFromFilters(
  filters: EntityFiltersState,
  dateFieldId: string,
): EntityCashFlowPeriod {
  const filter = filters[dateFieldId];
  if (filter?.kind !== "datetime") return { from: "", to: "" };
  return { from: filter.from.trim(), to: filter.to.trim() };
}

function filtersWithoutField(
  filters: EntityFiltersState,
  fieldId: string,
): EntityFiltersState {
  if (!(fieldId in filters)) return filters;
  const next = { ...filters };
  delete next[fieldId];
  return next;
}

function formatCashFlowExpense(value: number) {
  return formatEntityDecimalTotal(-Math.abs(value));
}

/** Серверские данные доски (B-07): вместо чтения стора. */
export type EntityBoardSource = {
  /** Контекст значений по записям доски и их меткам. */
  valueContext: EntityValueContext;
  /** fieldId → distinct id над видимым множеством — опции фильтров доски. */
  facets: Record<string, string[]>;
  /** Метки опций фильтров-связей. */
  labels: ErLabels;
  /** Видимых записей до лимита страницы — для плашки «Показаны первые 1000». */
  total: number;
};

type EntityBoardViewProps = {
  entity: Entity;
  records: EntityRecord[];
  title: string;
  /** `records` пришли с сервера (`useEntityBoardPage`); без него — из стора. */
  source?: EntityBoardSource;
  chromeCollapsed?: boolean;
  onChromeCollapsedChange?: (collapsed: boolean) => void;
  columnResizeMode?: boolean;
  hiddenColumnIds?: ReadonlySet<string>;
  /** Personal prefs: host field ids hidden from the filter bar. */
  hiddenFilterFieldIds?: ReadonlySet<string>;
  hiddenOptionIds?: Map<string, Set<string>> | null;
  /** Extra finance panel shown above the summary, for example DDS remainders. */
  lead?: ReactNode;
  /** Overrides the records panel mode from the page layout. */
  recordsMode?: "table" | "kanban";
  onEditRecord?: (record: EntityRecord) => void;
  canMutateRecord?: (record: EntityRecord) => boolean;
  onOpenRecord?: (record: EntityRecord) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onCreateChildRecord?: (groupValue: string, subgroupValue?: string) => void;
};

function PanelChrome({
  title,
  children,
  className,
}: {
  title: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-card p-3 shadow-xs",
        className,
      )}
    >
      {title ? (
        <h2 className="shrink-0 px-0.5 text-sm font-medium tracking-tight text-foreground">
          {title}
        </h2>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {children}
      </div>
    </section>
  );
}

function AggregatePanelView({
  entity,
  panel,
  rows,
  activeKey,
  onSelectRow,
}: {
  entity: Entity;
  panel: EntityPageAggregatePanel;
  rows: EntityAggregateRow[];
  activeKey: string | null;
  onSelectRow: (row: EntityAggregateRow) => void;
}) {
  const groupFields = panel.groupFieldIds
    .map((id) => entity.fields.find((field) => field.id === id) ?? null)
    .filter((field): field is NonNullable<typeof field> => field != null);
  const valueFields = panel.valueFieldIds
    .map((id) => entity.fields.find((field) => field.id === id) ?? null)
    .filter((field): field is NonNullable<typeof field> => field != null);
  const showCashFlow = Boolean(panel.cashFlow);

  if (groupFields.length === 0) {
    return (
      <p className="px-1 py-6 text-center text-sm text-muted-foreground">
        В настройках макета выберите, по каким полям строить сводку
      </p>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="px-1 py-6 text-center text-sm text-muted-foreground">
        Нет данных по текущим фильтрам
      </p>
    );
  }

  const footer = showCashFlow
    ? rows.reduce(
        (acc, row) => {
          const cf = row.cashFlow;
          if (!cf) return acc;
          return {
            opening:
              cf.opening == null
                ? acc.opening
                : (acc.opening ?? 0) + cf.opening,
            income: acc.income + cf.income,
            expense: acc.expense + cf.expense,
            closing: acc.closing + cf.closing,
            hasOpening: acc.hasOpening || cf.opening != null,
          };
        },
        {
          opening: null as number | null,
          income: 0,
          expense: 0,
          closing: 0,
          hasOpening: false,
        },
      )
    : null;

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {groupFields.map((field) => (
              <TableHead key={field.id} className="h-8 whitespace-nowrap">
                {getEntityFieldDisplayName(field)}
              </TableHead>
            ))}
            {showCashFlow ? (
              <>
                <TableHead className="whitespace-nowrap text-right">
                  Остаток на начало периода
                </TableHead>
                <TableHead className="whitespace-nowrap text-right">
                  Сумма прихода
                </TableHead>
                <TableHead className="whitespace-nowrap text-right">
                  Сумма расхода
                </TableHead>
                <TableHead className="whitespace-nowrap text-right">
                  Остаток на конец периода
                </TableHead>
              </>
            ) : null}
            {panel.showRecordCount ? (
              <TableHead className="whitespace-nowrap text-right">
                Кол-во
              </TableHead>
            ) : null}
            {valueFields.map((field) => (
              <TableHead
                key={field.id}
                className="h-8 w-36 whitespace-nowrap text-right"
              >
                {getEntityFieldDisplayName(field)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const active = activeKey === row.key;
            const cf = row.cashFlow;
            return (
              <TableRow
                key={row.key}
                className={cn(
                  "cursor-pointer",
                  active && "bg-muted/70 hover:bg-muted/70",
                )}
                onClick={() => onSelectRow(row)}
              >
                {row.groups.map((group) => (
                  <TableCell
                    key={group.fieldId}
                    className="whitespace-nowrap py-1"
                  >
                    {group.label}
                  </TableCell>
                ))}
                {showCashFlow ? (
                  <>
                    <TableCell className="text-right tabular-nums text-foreground">
                      {cf?.opening == null
                        ? "—"
                        : formatEntityDecimalTotal(cf.opening)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-[#16a34a]">
                      {formatEntityDecimalTotal(cf?.income ?? 0)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-[#dc2626]">
                      {formatCashFlowExpense(cf?.expense ?? 0)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-foreground">
                      {formatEntityDecimalTotal(cf?.closing ?? 0)}
                    </TableCell>
                  </>
                ) : null}
                {panel.showRecordCount ? (
                  <TableCell className="text-right tabular-nums">
                    {row.count}
                  </TableCell>
                ) : null}
                {valueFields.map((field) => (
                  <TableCell
                    key={field.id}
                    className="py-1 text-right tabular-nums"
                  >
                    {formatEntityDecimalTotal(row.totals[field.id] ?? 0)}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
        {!showCashFlow && rows.length > 0 ? (
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              <TableCell
                colSpan={groupFields.length}
                className="py-1 font-medium text-foreground"
              >
                Итого
              </TableCell>
              {panel.showRecordCount ? (
                <TableCell className="py-1 text-right font-medium tabular-nums">
                  {rows.reduce((sum, row) => sum + row.count, 0)}
                </TableCell>
              ) : null}
              {valueFields.map((field) => (
                <TableCell
                  key={field.id}
                  className="py-1 text-right font-medium tabular-nums"
                >
                  {formatEntityDecimalTotal(
                    rows.reduce(
                      (sum, row) => sum + (row.totals[field.id] ?? 0),
                      0,
                    ),
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        ) : null}
        {footer ? (
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              <TableCell
                colSpan={groupFields.length}
                className="font-medium text-foreground"
              >
                Итого
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums text-foreground">
                {footer.hasOpening
                  ? formatEntityDecimalTotal(footer.opening ?? 0)
                  : "—"}
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums text-[#16a34a]">
                {formatEntityDecimalTotal(footer.income)}
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums text-[#dc2626]">
                {formatCashFlowExpense(footer.expense)}
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums text-foreground">
                {formatEntityDecimalTotal(footer.closing)}
              </TableCell>
              {panel.showRecordCount ? (
                <TableCell className="text-right font-medium tabular-nums">
                  {rows.reduce((sum, row) => sum + row.count, 0)}
                </TableCell>
              ) : null}
              {valueFields.map((field) => (
                <TableCell
                  key={field.id}
                  className="text-right font-medium tabular-nums"
                >
                  {formatEntityDecimalTotal(
                    rows.reduce(
                      (sum, row) => sum + (row.totals[field.id] ?? 0),
                      0,
                    ),
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        ) : null}
      </Table>
    </div>
  );
}

function FiltersPanelView({
  entity,
  panel,
  scopeRecords,
  source,
  hiddenFilterFieldIds,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
}: {
  entity: Entity;
  panel: EntityPageFiltersPanel;
  scopeRecords: readonly EntityRecord[];
  source?: EntityBoardSource;
  hiddenFilterFieldIds?: ReadonlySet<string>;
  search: string;
  onSearchChange: (value: string) => void;
  filters: EntityFiltersState;
  onFiltersChange: (next: EntityFiltersState) => void;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const allFilterFields = applyHiddenBrowseFilterFields(
    getEntityBrowseFilterFields(entity, role),
    hiddenFilterFieldIds,
  );
  const fields =
    panel.fieldIds == null
      ? allFilterFields
      : panel.fieldIds
          .map((id) => allFilterFields.find((field) => field.id === id) ?? null)
          .filter((field): field is NonNullable<typeof field> => field != null);

  return (
    <EntityBrowseFilters
      entity={entity}
      fields={fields}
      entities={entities}
      scopeRecords={scopeRecords}
      facetValueIds={source?.facets}
      pageLabels={source?.labels}
      search={search}
      onSearchChange={onSearchChange}
      filters={filters}
      onFiltersChange={onFiltersChange}
      layout={panel.placement === "sidebar" ? "sidebar" : "bar"}
      compact={panel.placement === "sidebar"}
      searchId={`entity-board-filters-${panel.id}`}
    />
  );
}

function applyDrillFilters(
  filters: EntityFiltersState,
  row: EntityAggregateRow | null,
): EntityFiltersState {
  if (!row) return filters;
  const next = { ...filters };
  for (const group of row.groups) {
    next[group.fieldId] = { kind: "list", optionIds: [group.valueId] };
  }
  return next;
}

function BoardPanel({
  entity,
  panel,
  title,
  scopeRecords,
  filteredRecords,
  aggregateRows,
  drillKey,
  onDrill,
  source,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
  columnResizeMode = false,
  hiddenColumnIds,
  hiddenFilterFieldIds,
  hiddenOptionIds,
  onEditRecord,
  canMutateRecord,
  onOpenRecord,
  onOpenRelation,
  onCreateChildRecord,
  recordsMode,
}: {
  entity: Entity;
  panel: EntityPagePanel;
  recordsMode?: "table" | "kanban";
  title: string;
  scopeRecords: readonly EntityRecord[];
  filteredRecords: EntityRecord[];
  aggregateRows: EntityAggregateRow[];
  drillKey: string | null;
  onDrill: (row: EntityAggregateRow) => void;
  source?: EntityBoardSource;
  search: string;
  onSearchChange: (value: string) => void;
  filters: EntityFiltersState;
  onFiltersChange: (next: EntityFiltersState) => void;
  columnResizeMode?: boolean;
  hiddenColumnIds?: ReadonlySet<string>;
  hiddenFilterFieldIds?: ReadonlySet<string>;
  hiddenOptionIds?: Map<string, Set<string>> | null;
  onEditRecord?: (record: EntityRecord) => void;
  canMutateRecord?: (record: EntityRecord) => boolean;
  onOpenRecord?: (record: EntityRecord) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onCreateChildRecord?: (groupValue: string, subgroupValue?: string) => void;
}) {
  if (panel.type === "records") {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        {panel.title ? (
          <h2 className="mb-2 shrink-0 px-0.5 text-sm font-medium tracking-tight">
            {panel.title}
          </h2>
        ) : null}
        {(recordsMode ?? panel.mode) === "kanban" ? (
          <EntityKanbanView
            entity={entity}
            records={filteredRecords}
            valueContext={source?.valueContext}
            hiddenOptionIds={hiddenOptionIds ?? null}
            hiddenFilterFieldIds={hiddenFilterFieldIds}
            title={title}
            hideFilters
            onOpenRecord={onOpenRecord}
          />
        ) : (
          <EntityTableView
            entity={entity}
            records={filteredRecords}
            valueContext={source?.valueContext}
            totalCount={scopeRecords.length}
            title={title}
            hideFilters
            columnResizeMode={columnResizeMode}
            hiddenColumnIds={hiddenColumnIds}
            onEditRecord={onEditRecord}
            canMutateRecord={canMutateRecord}
            onOpenRecord={onOpenRecord}
            onOpenRelation={onOpenRelation}
            onCreateChildRecord={onCreateChildRecord}
          />
        )}
      </div>
    );
  }

  if (panel.type === "aggregate") {
    return (
      <PanelChrome
        title={panel.title}
        className="h-full max-h-[min(20rem,40vh)] gap-0 p-0 [&>h2]:px-3 [&>h2]:pt-3"
      >
        <AggregatePanelView
          entity={entity}
          panel={panel}
          rows={aggregateRows}
          activeKey={drillKey}
          onSelectRow={onDrill}
        />
      </PanelChrome>
    );
  }

  return (
    <PanelChrome
      title={panel.title ?? "Фильтры"}
      className="h-full gap-2 p-2.5"
    >
      <FiltersPanelView
        entity={entity}
        panel={panel}
        scopeRecords={scopeRecords}
        source={source}
        hiddenFilterFieldIds={hiddenFilterFieldIds}
        search={search}
        onSearchChange={onSearchChange}
        filters={filters}
        onFiltersChange={onFiltersChange}
      />
    </PanelChrome>
  );
}

export function EntityBoardView({
  entity,
  records,
  source,
  title,
  chromeCollapsed = false,
  onChromeCollapsedChange,
  columnResizeMode = false,
  hiddenColumnIds,
  hiddenFilterFieldIds,
  hiddenOptionIds,
  lead,
  recordsMode,
  onEditRecord,
  canMutateRecord,
  onOpenRecord,
  onOpenRelation,
  onCreateChildRecord,
}: EntityBoardViewProps) {
  const role = useCurrentRole();
  const layout = entity.pageLayout;
  const storeValueContext = useDisplayValueContext(entity);
  const valueContext = source?.valueContext ?? storeValueContext;
  const { entities } = useEntityConfig();
  const { search, setSearch, filters, setFilters } =
    usePersistedEntityBrowseFilters(entityBrowseFilterStorageKeys(entity.id));
  const [drillRow, setDrillRow] = useState<EntityAggregateRow | null>(null);

  const hiddenFieldIds = useMemo(
    () => roleHiddenFieldIds(role, entity),
    [entity, role],
  );
  const filterFields = useMemo(
    () =>
      applyHiddenBrowseFilterFields(
        getEntityBrowseFilterFields(entity, role),
        hiddenFilterFieldIds,
      ),
    [entity, hiddenFilterFieldIds, role],
  );

  const hasFiltersPanel = Boolean(
    layout?.panels.some((panel) => panel.type === "filters"),
  );

  const activeFilterCount = useMemo(() => {
    let count = filterFields.filter((field) =>
      isEntityFilterActive(filters[field.id]),
    ).length;
    if (search.trim()) count += 1;
    if (drillRow) count += 1;
    return count;
  }, [drillRow, filterFields, filters, search]);

  /** Shared search + filters (drill-down does not shrink the aggregate). */
  const scopedRecords = useMemo(
    () =>
      records.filter(
        (record) =>
          recordMatchesSearch(
            valueContext,
            entity,
            record,
            search,
            hiddenFieldIds,
          ) &&
          recordMatchesFilters(
            valueContext,
            entity,
            record,
            filterFields,
            filters,
          ),
      ),
    [
      entity,
      filterFields,
      filters,
      hiddenFieldIds,
      records,
      search,
      valueContext,
    ],
  );

  const registryRecords = useMemo(() => {
    if (!drillRow) return scopedRecords;
    const drilled = applyDrillFilters(filters, drillRow);
    return scopedRecords.filter((record) =>
      recordMatchesFilters(valueContext, entity, record, filterFields, drilled),
    );
  }, [drillRow, entity, filterFields, filters, scopedRecords, valueContext]);

  const aggregatePanels = useMemo(
    () =>
      layout?.panels.filter(
        (panel): panel is EntityPageAggregatePanel =>
          panel.type === "aggregate",
      ) ?? [],
    [layout],
  );

  const aggregateByPanelId = useMemo(() => {
    const map = new Map<string, EntityAggregateRow[]>();
    for (const panel of aggregatePanels) {
      if (panel.cashFlow) {
        const dateFieldId = panel.cashFlow.dateFieldId;
        const historyFilters = filtersWithoutField(filters, dateFieldId);
        const historyRecords = records.filter(
          (record) =>
            recordMatchesSearch(
              valueContext,
              entity,
              record,
              search,
              hiddenFieldIds,
            ) &&
            recordMatchesFilters(
              valueContext,
              entity,
              record,
              filterFields,
              historyFilters,
            ),
        );
        const period = cashFlowPeriodFromFilters(filters, dateFieldId);
        map.set(
          panel.id,
          buildEntityCashFlowRows(
            valueContext,
            entity,
            historyRecords,
            panel,
            period,
          ),
        );
        continue;
      }
      map.set(
        panel.id,
        buildEntityAggregateRows(
          valueContext,
          entity,
          panel.ignoreFilters ? records : scopedRecords,
          panel,
        ),
      );
    }
    return map;
  }, [
    aggregatePanels,
    entity,
    filterFields,
    filters,
    hiddenFieldIds,
    records,
    scopedRecords,
    search,
    valueContext,
  ]);

  if (!layout || !hasEntityPageLayout(entity)) {
    return (
      <EntityTableView
        entity={entity}
        records={records}
        valueContext={source?.valueContext}
        totalCount={records.length}
        title={title}
        columnResizeMode={columnResizeMode}
        hiddenColumnIds={hiddenColumnIds}
        onEditRecord={onEditRecord}
        canMutateRecord={canMutateRecord}
        onOpenRecord={onOpenRecord}
        onOpenRelation={onOpenRelation}
        onCreateChildRecord={onCreateChildRecord}
      />
    );
  }

  // Narrowed copy — nested helpers below don't retain the null guard.
  const pageLayout = layout;

  function handleDrill(row: EntityAggregateRow) {
    setDrillRow((current) => (current?.key === row.key ? null : row));
  }

  function handleFiltersChange(next: EntityFiltersState) {
    setDrillRow(null);
    setFilters(next);
  }

  function handleSearchChange(value: string) {
    setDrillRow(null);
    setSearch(value);
  }

  const isRecordsRow = (panelIds: string[]) =>
    panelIds.some(
      (id) => getEntityPagePanel(pageLayout, id)?.type === "records",
    );

  const chromeRows = pageLayout.rows.filter(
    (row) => !isRecordsRow(row.panelIds),
  );
  const fillRows = pageLayout.rows.filter((row) => isRecordsRow(row.panelIds));
  const hasChrome = chromeRows.length > 0 || !hasFiltersPanel || Boolean(lead);
  const leadBesideChrome = Boolean(lead) && aggregatePanels.length === 0;

  function renderRow(
    row: (typeof pageLayout.rows)[number],
    opts: { fill: boolean },
  ) {
    const chromeColumns = row.columns
      .map((fraction, index) => {
        const panel = getEntityPagePanel(pageLayout, row.panelIds[index] ?? "");
        if (panel?.type === "filters") {
          return `minmax(min(100%, 22rem), ${fraction}fr)`;
        }
        return `minmax(0, ${fraction}fr)`;
      })
      .join(" ");

    return (
      <div
        key={row.id}
        className={cn(
          "grid min-w-0 gap-3",
          opts.fill
            ? "min-h-0 flex-1"
            : "h-full shrink-0 items-stretch max-xl:grid-cols-1 xl:[grid-template-columns:var(--board-template)]",
        )}
        style={
          opts.fill
            ? {
                gridTemplateColumns: row.columns
                  .map((fraction) => `${fraction}fr`)
                  .join(" "),
              }
            : { ["--board-template" as string]: chromeColumns }
        }
      >
        {row.panelIds.map((panelId) => {
          const panel = getEntityPagePanel(pageLayout, panelId);
          if (!panel) return null;
          const panelNode = (
            <BoardPanel
              entity={entity}
              panel={panel}
              title={title}
              scopeRecords={records}
              filteredRecords={registryRecords}
              aggregateRows={aggregateByPanelId.get(panelId) ?? []}
              drillKey={drillRow?.key ?? null}
              onDrill={handleDrill}
              source={source}
              search={search}
              onSearchChange={handleSearchChange}
              filters={filters}
              onFiltersChange={handleFiltersChange}
              columnResizeMode={columnResizeMode}
              hiddenColumnIds={hiddenColumnIds}
              hiddenFilterFieldIds={hiddenFilterFieldIds}
              hiddenOptionIds={hiddenOptionIds}
              recordsMode={recordsMode}
              onEditRecord={onEditRecord}
              canMutateRecord={canMutateRecord}
              onOpenRecord={onOpenRecord}
              onOpenRelation={onOpenRelation}
              onCreateChildRecord={onCreateChildRecord}
            />
          );
          if (lead && panel.type === "aggregate") {
            return (
              <div key={panelId} className="flex min-w-0 flex-col gap-3">
                {lead}
                {panelNode}
              </div>
            );
          }
          return (
            <div
              key={panelId}
              className={
                opts.fill
                  ? "flex min-h-0 min-w-0 flex-col"
                  : "flex h-full min-w-0 flex-col"
              }
            >
              {panelNode}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {hasChrome ? (
        chromeCollapsed ? (
          <button
            type="button"
            onClick={() => onChromeCollapsedChange?.(false)}
            className="flex h-9 w-full shrink-0 items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 text-left shadow-xs transition-colors hover:bg-muted/40"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium">
                Сводка и фильтры
              </span>
              {activeFilterCount > 0 ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-primary/10 px-1.5 text-[11px] font-medium tabular-nums text-primary">
                  {activeFilterCount}
                </span>
              ) : null}
            </span>
            <ChevronDown
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </button>
        ) : (
          <div className="flex shrink-0 flex-col gap-3">
            {hasFiltersPanel ? null : (
              <EntityBrowseFilters
                entity={entity}
                fields={filterFields}
                entities={entities}
                scopeRecords={records}
                facetValueIds={source?.facets}
                pageLabels={source?.labels}
                search={search}
                onSearchChange={handleSearchChange}
                filters={filters}
                onFiltersChange={handleFiltersChange}
                searchId="entity-board-shared-search"
              />
            )}

            {leadBesideChrome && chromeRows.length === 0 ? lead : null}
            {chromeRows.map((row, index) => {
              const rowNode = renderRow(row, { fill: false });
              if (!leadBesideChrome || index > 0) return rowNode;
              return (
                <div
                  key={row.id}
                  className="grid min-w-0 shrink-0 items-stretch gap-3 max-xl:grid-cols-1 xl:grid-cols-[minmax(0,2fr)_minmax(min(100%,24rem),1fr)]"
                >
                  <div className="flex h-full min-w-0 flex-col">{lead}</div>
                  {rowNode}
                </div>
              );
            })}
          </div>
        )
      ) : null}

      {fillRows.map((row) => renderRow(row, { fill: true }))}

      {source && source.total > records.length ? (
        <ServerPageLimitPlate shown={records.length} total={source.total} />
      ) : null}
    </div>
  );
}
