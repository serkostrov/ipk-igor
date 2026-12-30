import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Scissors,
  Table2,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { RecordLink } from "@/shared/ui/app-location-link";
import { RecordDeleteConfirmDialog } from "./RecordDeleteConfirmDialog";
import {
  ServerPageError,
  ServerPageLimitPlate,
  ServerPageSkeleton,
} from "./ServerPageLimitPlate";
import { useEnsureAutomationTimeHours } from "./use-automation-time-hours";
import { Switch } from "@/shared/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { cn } from "@/shared/lib/cn";
import {
  buildEntityTableDisplayColumns,
  entityTableDisplayColumnIncludeInTotal,
  formatEntityDecimalTotal,
  getEntityFieldFractionDigits,
  getEntityContactHref,
  getEntityFieldDisplayName,
  getEntityFieldTypeLabel,
  getEntityListParentField,
  getEntityRelationTargetId,
  getEntityTableDisplayColumnNumber,
  getEntityUrlHref,
  getVisibleListOptions,
  resolveEntityListFieldOptions,
  resolveEntityListFieldPresentation,
  formatRecordFieldValue,
  getEntityForRecord,
  getRecordFieldIds,
  isEntityComputedListField,
  isEntityNameField,
  isEntityNumericFieldType,
  isEntityTableDisplayColumnNumeric,
  isRecordValueDecorated,
  ListSelect,
  ListValueDisplay,
  RecordValue,
  usePrefetchEntitySchemaVersions,
  type EntityValueContext,
  parseEntityListValueIds,
  parseEntityRelationIds,
  applyEntityFieldValue,
  removeEntityRecord,
  resolveEntityTableDisplayColumnField,
  resolveRelationRecordLabel,
  countNestedChildrenByHost,
  findEntityManagerUserField,
  flattenEntityTableHierarchyRows,
  orderEntityTableHierarchyRowsByRecordIds,
  getSystemUserName,
  hostIdsWithOverdueSubtasks,
  isEntityTableRelationGroupsNestedSubgroup,
  isEntityTableSelfHierarchyField,
  isTaskOverdueSubjectEntity,
  isTaskRecordOverdue,
  parseEntityTableParentGroupIds,
  parseEntityTableRelationGroupsNestedIds,
  resolveEntityTableHierarchyGroupRecord,
  resolveEntityTableNestedTarget,
  resolveEntityTableParentField,
  resolveEntityTableSubgroupField,
  sortTaskRecordsByOverdue,
  TaskOverdueChip,
  updateEntityRecord,
  updateEntityTableColumnWidths,
  filterDeptCalculationRecordsForAssignee,
  useCurrentUserRecordId,
  useEntityConfig,
  DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  ENTITY_TABLE_PAGE_SIZES,
  ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
  getNextEntityRecordSort,
  isEntityTablePageSize,
  parseEntityRecordSort,
  parseEntityTablePageSize,
  sortEntityRecords,
  type Entity,
  type EntityRecord,
  type EntityRecordSortDirection,
} from "@/entities/entity";
import {
  canField,
  readVisibleEntityRecords,
  useCanEntity,
  useCurrentRole,
  useDisplayValueContext,
} from "@/entities/access";
import {
  fetchAutomationTasks,
  filterSelectableListOptions,
  getSelectableStageOptionIds,
  type AutomationTask,
} from "@/entities/automation";
import { getSessionUser } from "@/entities/session";
import {
  isDeptCalculationsEntity,
  isDeptCalculationsHardReadOnly,
  excludePaymentRegistryPaidStatusOptions,
  isPaymentRegistryEntity,
  isTkpDepartmentHeadRole,
  PaymentRegistrySplitDialog,
  resolveDdsAmountToneClass,
} from "@/features/hardcode";
import {
  filterVisibleEntityTableColumns,
  getEntityTableEligibleFields,
} from "@/features/entity-table-column-prefs";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { pluralRu } from "@/shared/lib/plural";
import { TreeBranchGuides } from "@/shared/ui/tree-branch-guides";
import { TablePagination } from "@/shared/ui/table-pagination";
import {
  ENTITY_TABLE_ACTIONS_WIDTH,
  ENTITY_TABLE_SELECT_WIDTH,
  getEntityTableHeaderMinWidth,
} from "../lib/table-column-width";
import { resolveEntityTableColumnLayout } from "../lib/resolve-table-column-layout";
import {
  ENTITY_TABLE_RESIZE_MIN_WIDTH_PX,
  clampEntityTableColumnPercent,
  getEntityTableDataAreaWidthPx,
  measureEntityTableColumnPercents,
  minEntityTableColumnPercent,
} from "../lib/entity-table-column-resize";
import { EntityTableColumnResizeHandle } from "./EntityTableColumnResizeHandle";
import { DeptCalculationsView } from "./DeptCalculationsView";
import { useRecordListChange } from "./use-record-list-change";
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
} from "./EntityBrowseFilters";
import type { EntityTablePage } from "./use-entity-table-page";

/** Stable identity for the loading fallback so renders don't churn. */
const EMPTY_NESTED_COUNT_BY_HOST = new Map<string, number>();
const EMPTY_OVERDUE_HOST_IDS = new Set<string>();
const EMPTY_DEPT_CALCULATION_RECORDS: EntityRecord[] = [];

const dataTableHeadClass =
  "sticky top-0 z-10 h-9 border-b border-border bg-muted px-3 text-[11px] font-semibold tracking-wide whitespace-nowrap text-foreground/65 uppercase";

const dataTableActionsHeadClass =
  "sticky top-0 z-10 h-9 w-[7.5rem] min-w-[7.5rem] max-w-[7.5rem] border-b border-border bg-muted px-2 text-right text-[11px] font-semibold tracking-wide text-foreground/65 uppercase";

const dataTableFootClass =
  "h-9 min-w-0 overflow-hidden px-3 py-0 text-foreground/90";

const dataTableActionsFootClass =
  "h-9 w-[7.5rem] min-w-[7.5rem] max-w-[7.5rem] overflow-hidden px-2 py-0";

/** Stays at the bottom of the table viewport, directly above pagination. */
const dataTableFooterClass =
  "sticky bottom-0 z-[5] border-t border-border bg-muted [&>tr]:h-9 [&>tr]:border-0";

function TableSelectCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  "aria-label": ariaLabel,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  "aria-label": string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={checked}
      aria-checked={indeterminate ? "mixed" : checked}
      role="checkbox"
      onClick={(event) => {
        event.stopPropagation();
        onChange();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checked || indeterminate
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border/80 bg-background hover:border-foreground/30",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      {checked ? (
        <Check className="size-2.5" strokeWidth={3} aria-hidden />
      ) : indeterminate ? (
        <span className="block h-0.5 w-2 rounded-full bg-primary-foreground" />
      ) : null}
    </button>
  );
}

/** Compact step per nesting level — keeps names readable at depth 3+. */
const HIERARCHY_DEPTH_STEP_PX = 18;
/** Guide stem inset for depth 1 (aligns with size-5 chevron center). */
const HIERARCHY_GUIDE_BASE_LEFT_PX = 10;
/** First column floor when the table is a belonging / self tree. */
const HIERARCHY_NAME_COL_MIN_WIDTH = 300;

/**
 * Tree gutter matches the group / record chevron column (size-6).
 * Stem centers on the chevron; arm ends before padded content.
 * `depth` 1 — under a root; 2+ — deeper nest (arbitrary belonging levels).
 */
function HierarchyTreeGuides({
  isFirst,
  isLast,
  depth = 1,
}: {
  isFirst: boolean;
  isLast: boolean;
  depth?: number;
}) {
  const level = Math.max(1, depth);
  const leftPx =
    HIERARCHY_GUIDE_BASE_LEFT_PX + (level - 1) * HIERARCHY_DEPTH_STEP_PX;
  return (
    <div
      className="pointer-events-none absolute inset-y-0 w-6"
      style={{ left: leftPx }}
    >
      <TreeBranchGuides
        isFirst={isFirst}
        isLast={isLast}
        className="left-1/2"
        armClassName="w-2"
      />
    </div>
  );
}

function hierarchyContentPadPx(depth: number) {
  if (depth <= 0) return 0;
  return depth * HIERARCHY_DEPTH_STEP_PX;
}

type EntityTableViewProps = {
  entity: Entity;
  /** Records in scope (quick filter, hidden options) before search and filters. */
  records: EntityRecord[];
  /**
   * Серверная страница (B-05): строки/итоги/фасеты из `er_records_page`;
   * поиск, фильтры, сортировка и страница читаются из неё же. Без неё —
   * прежний клиентский пайплайн по `records`.
   */
  serverPage?: EntityTablePage | null;
  /**
   * Серверский контекст значений по `records` (панель записей доски, B-07):
   * без него — сторовый контекст сущности.
   */
  valueContext?: EntityValueContext;
  /** Записей до поиска и фильтров доски — отличает «пусто» от «отфильтровано». */
  totalCount?: number;
  title: string;
  /** Pencil — quick edit dialog. */
  onEditRecord?: (record: EntityRecord) => void;
  /**
   * Per-record edit/delete affordance (e.g. «Задачи»: only постановщик).
   * When omitted, entity ACL alone decides.
   */
  canMutateRecord?: (record: EntityRecord) => boolean;
  /** Row click — open full record (optional). */
  onOpenRecord?: (record: EntityRecord) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  /**
   * Create a record under this hierarchy group.
   * `groupValue` — parent group option id; `subgroupValue` — optional subgroup.
   */
  onCreateChildRecord?: (groupValue: string, subgroupValue?: string) => void;
  /** Hide the filter bar (filters applied upstream, e.g. board layout). */
  hideFilters?: boolean;
  /**
   * When true, show Excel-like column border handles. Other columns keep
   * their width while one is resized; overflow enables horizontal scroll.
   */
  columnResizeMode?: boolean;
  /** Personal hide set (`EntityTableDisplayColumn.id`) from user prefs. */
  hiddenColumnIds?: ReadonlySet<string>;
  /** Personal prefs: host field ids hidden from the filter bar. */
  hiddenFilterFieldIds?: ReadonlySet<string>;
};

function SortIcon({
  direction,
}: {
  direction: EntityRecordSortDirection | null;
}) {
  if (direction === "asc") return <ArrowUp className="size-3 shrink-0" />;
  if (direction === "desc") return <ArrowDown className="size-3 shrink-0" />;
  return (
    <ArrowUpDown className="size-3 shrink-0 opacity-0 transition-opacity group-hover/sort:opacity-60" />
  );
}

function getRecordTitle(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
) {
  const schemaEntity = getEntityForRecord(entity.id, record) ?? entity;
  const nameField = schemaEntity.fields.find((field) =>
    isEntityNameField(field),
  );
  if (!nameField) return "эту запись";
  const label = formatRecordFieldValue(ctx, schemaEntity, record, nameField);
  if (!label.trim() || label === "—") return "эту запись";
  return `«${label}»`;
}

function FieldEmptyState({ title }: { title: string }) {
  return (
    <div className="flex min-h-72 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <Table2 className="size-5" aria-hidden />
      </span>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">Сначала добавьте поля</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          В настройках сущности «{title}» создайте поля — они станут колонками
          этой таблицы.
        </p>
      </div>
    </div>
  );
}

function DeptCalculationsEntityTableView({
  entity,
  records,
}: EntityTableViewProps) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  const needsFilter = isTkpDepartmentHeadRole(role);
  const hardReadOnly = isDeptCalculationsHardReadOnly(role, entity.id);
  const filtered = useAsyncValue(() => {
    if (!needsFilter) return Promise.resolve(records);
    const sessionId = getSessionUser()?.id ?? null;
    return filterDeptCalculationRecordsForAssignee({
      entity,
      records,
      entities,
      assigneeUserId: currentUserRecordId ?? sessionId,
      assigneeUserIds: [currentUserRecordId, sessionId].filter(
        (id): id is string => Boolean(id),
      ),
      restrictToOwnDepartments: true,
    });
  }, [currentUserRecordId, entities, entity, needsFilter, records]);
  // Dept-head scope is async; show nothing until it resolves rather than
  // flashing other departments' rows. Other roles use the records as-is.
  const visibleRecords = needsFilter
    ? filtered.status === "ready"
      ? filtered.value
      : EMPTY_DEPT_CALCULATION_RECORDS
    : records;

  // Heads / browse-only defaults: read-only unless Role Editor grants update.
  // Admin / ACL correction keeps full edit (`null`). Host-row pencil is never shown.
  const editableRecordIds = hardReadOnly ? new Set<string>() : null;

  return (
    <DeptCalculationsView
      entity={entity}
      records={visibleRecords}
      editableRecordIds={editableRecordIds}
    />
  );
}

export function EntityTableView(props: EntityTableViewProps) {
  if (isDeptCalculationsEntity(props.entity)) {
    return <DeptCalculationsEntityTableView {...props} />;
  }
  return <EntityTableViewInner {...props} />;
}

function EntityTableViewInner({
  entity,
  records: propRecords,
  serverPage: serverPageProp = null,
  title,
  onEditRecord,
  canMutateRecord,
  onOpenRecord,
  onOpenRelation,
  onCreateChildRecord,
  hideFilters = false,
  columnResizeMode = false,
  hiddenColumnIds,
  hiddenFilterFieldIds,
  valueContext: boardValueContext,
  totalCount,
}: EntityTableViewProps) {
  const { entities } = useEntityConfig();
  const server = serverPageProp;
  const localValueContext = useDisplayValueContext(entity);
  const valueContext = server
    ? server.valueContext
    : (boardValueContext ?? localValueContext);
  // Серверные строки перекрывают записи скоупа: все нижние потребители
  // (иерархия, суммы групп, выделение, префетчи) читают их как `records`.
  const records = server ? server.rows : propRecords;
  const canDelete = useCanEntity(entity.id, "delete");
  const canUpdate = useCanEntity(entity.id, "update");
  const showRegistrySplit = isPaymentRegistryEntity(entity) && canUpdate;
  usePrefetchEntitySchemaVersions(entity.id, records);
  const automationTimeRecordIds = useMemo(
    () => records.map((record) => record.id),
    [records],
  );
  useEnsureAutomationTimeHours(entity, automationTimeRecordIds);
  // Relation labels for growing targets are primed centrally by
  // `useEntityValueContext`, so names resolve even for records not kept locally.
  const { requestListChange, dialog: listChangeDialog } = useRecordListChange();
  const {
    search: localSearch,
    setSearch: localSetSearch,
    filters: localFilters,
    setFilters: localSetFilters,
  } = usePersistedEntityBrowseFilters(entityBrowseFilterStorageKeys(entity.id));
  const search = server ? server.search : localSearch;
  const setSearch = server ? server.setSearch : localSetSearch;
  const filters = server ? server.filters : localFilters;
  const setFilters = server ? server.setFilters : localSetFilters;
  /** Live widths while dragging / after materialize; null = use field config. */
  const [draftColumnPercents, setDraftColumnPercents] = useState<
    number[] | null
  >(null);
  const [resizingColumnIndex, setResizingColumnIndex] = useState<number | null>(
    null,
  );
  const tableRef = useRef<HTMLTableElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [dataAreaWidthPx, setDataAreaWidthPx] = useState(0);
  const [localSort, localSetSort] = useLocalStorageState(
    `entity-table-sort:${entity.id}`,
    parseEntityRecordSort,
    null,
  );
  const [localPageSize, localSetPageSize] = useLocalStorageState(
    ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
    parseEntityTablePageSize,
    DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  );
  const [localPage, localSetPage] = useState(1);
  const sort = server ? server.sort : localSort;
  const setSort = server ? server.setSort : localSetSort;
  const pageSize = server ? server.pageSize : localPageSize;
  const setPageSize = server ? server.setPageSize : localSetPageSize;
  const page = server ? server.page : localPage;
  const setPage = server ? server.setPage : localSetPage;
  const [pendingDelete, setPendingDelete] = useState<EntityRecord | null>(null);
  const [splitRecord, setSplitRecord] = useState<EntityRecord | null>(null);
  const [pendingBulkDelete, setPendingBulkDelete] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** Hierarchy groups start collapsed; ids here are expanded by the user. */
  const [expandedHierarchyIds, setExpandedHierarchyIds] = useState(
    () => new Set<string>(),
  );
  const massSelection = entity.tableMassSelection === true && canDelete;
  const parentField = useMemo(
    () => resolveEntityTableParentField(entity),
    [entity],
  );
  const subgroupField = useMemo(
    () => resolveEntityTableSubgroupField(entity),
    [entity],
  );
  const isSelfHierarchy = Boolean(
    parentField &&
    !subgroupField &&
    isEntityTableSelfHierarchyField(parentField, entity.id),
  );
  const nestedTarget = useMemo(
    () => resolveEntityTableNestedTarget(entity, entities),
    [entity, entities],
  );
  const recordIdsKey = records.map((item) => item.id).join("\0");
  const pendingTasksResult = useAsyncValue(() => {
    const ids = recordIdsKey ? recordIdsKey.split("\0") : [];
    if (ids.length === 0) return Promise.resolve([] as AutomationTask[]);
    return fetchAutomationTasks({
      recordIds: ids,
      status: ["pending", "returned"],
    }).catch(() => [] as AutomationTask[]);
  }, [recordIdsKey]);
  const pendingTasksByRecord = useMemo(() => {
    const map = new Map<string, AutomationTask[]>();
    if (pendingTasksResult.status !== "ready") return map;
    for (const task of pendingTasksResult.value) {
      const list = map.get(task.recordId);
      if (list) list.push(task);
      else map.set(task.recordId, [task]);
    }
    return map;
  }, [pendingTasksResult]);
  const nestedChildMetaValue = useAsyncValue(async () => {
    if (!nestedTarget) {
      return {
        counts: EMPTY_NESTED_COUNT_BY_HOST,
        overdueHosts: EMPTY_OVERDUE_HOST_IDS,
      };
    }
    const visible = await readVisibleEntityRecords(nestedTarget.entity);
    return {
      counts: await countNestedChildrenByHost(nestedTarget, visible),
      overdueHosts: hostIdsWithOverdueSubtasks(nestedTarget, visible, {
        entities,
      }),
    };
  }, [entities, nestedTarget]);
  const nestedChildCountByHost =
    nestedChildMetaValue.status === "ready"
      ? nestedChildMetaValue.value.counts
      : EMPTY_NESTED_COUNT_BY_HOST;
  const hostsWithOverdueSubtasks =
    nestedChildMetaValue.status === "ready"
      ? nestedChildMetaValue.value.overdueHosts
      : EMPTY_OVERDUE_HOST_IDS;
  const trackerOverdueList = isTaskOverdueSubjectEntity(entity);
  const subgroupRelationGroupsDepth: 0 | 1 =
    isEntityTableRelationGroupsNestedSubgroup(parentField, subgroupField)
      ? 1
      : 0;
  const role = useCurrentRole();
  const tableFields = useMemo(
    () => getEntityTableEligibleFields(entity, role),
    [entity, role],
  );
  const tableColumns = useMemo(() => {
    const columns = buildEntityTableDisplayColumns(tableFields);
    if (!hiddenColumnIds || hiddenColumnIds.size === 0) return columns;
    return filterVisibleEntityTableColumns(columns, hiddenColumnIds);
  }, [hiddenColumnIds, tableFields]);

  const columnResizeScopeKey = `${entity.id}:${tableColumns.length}:${columnResizeMode ? 1 : 0}`;
  const [activeColumnResizeScopeKey, setActiveColumnResizeScopeKey] =
    useState(columnResizeScopeKey);
  if (activeColumnResizeScopeKey !== columnResizeScopeKey) {
    setActiveColumnResizeScopeKey(columnResizeScopeKey);
    setDraftColumnPercents(null);
    setResizingColumnIndex(null);
  }

  useEffect(() => {
    if (resizingColumnIndex == null) return;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
  }, [resizingColumnIndex]);

  const tableFixedColsWidth =
    ENTITY_TABLE_ACTIONS_WIDTH +
    (massSelection ? ENTITY_TABLE_SELECT_WIDTH : 0);

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      setDataAreaWidthPx(Math.max(1, width - tableFixedColsWidth));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [tableFixedColsWidth, tableColumns.length, columnResizeMode]);

  const hiddenFieldIds = useMemo(
    () => roleHiddenFieldIds(role, entity),
    [entity, role],
  );
  const filterFields = applyHiddenBrowseFilterFields(
    getEntityBrowseFilterFields(entity, role).filter(
      (field) => field.id !== parentField?.id && field.id !== subgroupField?.id,
    ),
    hiddenFilterFieldIds,
  );

  const [selectionEntityId, setSelectionEntityId] = useState(entity.id);
  if (selectionEntityId !== entity.id) {
    setSelectionEntityId(entity.id);
    setSelectedIds([]);
    setExpandedHierarchyIds(new Set());
  }

  const [selectionMassEnabled, setSelectionMassEnabled] =
    useState(massSelection);
  if (selectionMassEnabled !== massSelection) {
    setSelectionMassEnabled(massSelection);
    if (!massSelection) setSelectedIds([]);
  }

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);
  const sortKey = sort ? `${sort.fieldId}:${sort.direction}` : "";
  const paginationResetKey = `${entity.id}|${search}|${filtersKey}|${sortKey}|${pageSize}|${parentField?.id ?? ""}|${subgroupField?.id ?? ""}`;
  const [activePaginationKey, setActivePaginationKey] =
    useState(paginationResetKey);

  let effectivePage = page;
  if (activePaginationKey !== paginationResetKey) {
    setActivePaginationKey(paginationResetKey);
    setPage(1);
    effectivePage = 1;
  }

  const matchedRecords = useMemo(() => {
    if (server) {
      // Default tracker order: overdue first, then earliest due.
      // Server page uses the same rule; this keeps the page stable if
      // the current slice still needs a local pass.
      if (!sort && trackerOverdueList) {
        return sortTaskRecordsByOverdue(entity, server.rows, {
          entities: valueContext.entities,
          today: valueContext.today,
        });
      }
      return server.rows;
    }
    const filtered = records.filter(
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
    );
    const sorted = sortEntityRecords(valueContext, entity, filtered, sort);
    if (!sort && trackerOverdueList) {
      return sortTaskRecordsByOverdue(entity, sorted, {
        entities: valueContext.entities,
        today: valueContext.today,
      });
    }
    return sorted;
  }, [
    entity,
    filterFields,
    filters,
    hiddenFieldIds,
    records,
    search,
    server,
    sort,
    trackerOverdueList,
    valueContext,
  ]);

  const filteredRecords = matchedRecords;

  const hierarchyGroupIds = useMemo(() => {
    if (!parentField) return new Set<string>();
    if (isSelfHierarchy) {
      // Fully expand once to discover every node that has children.
      const fullyExpanded = new Set(filteredRecords.map((record) => record.id));
      return new Set(
        flattenEntityTableHierarchyRows(
          filteredRecords,
          parentField,
          fullyExpanded,
          entities,
          subgroupField,
          entity.id,
        ).flatMap((row) =>
          row.kind === "record" && (row.childCount ?? 0) > 0
            ? [row.record.id]
            : [],
        ),
      );
    }
    const rootIds = new Set<string>();
    for (const record of filteredRecords) {
      for (const id of parseEntityTableParentGroupIds(
        parentField,
        record.values[parentField.id],
      )) {
        rootIds.add(id);
      }
    }
    // Expand roots so subgroup row ids appear in the scan.
    return new Set(
      flattenEntityTableHierarchyRows(
        filteredRecords,
        parentField,
        rootIds,
        entities,
        subgroupField,
        entity.id,
      )
        .filter((row) => row.kind === "group")
        .map((row) => row.id),
    );
  }, [
    entities,
    entity.id,
    filteredRecords,
    isSelfHierarchy,
    parentField,
    subgroupField,
  ]);

  const effectiveExpandedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of expandedHierarchyIds) {
      if (hierarchyGroupIds.has(id)) next.add(id);
    }
    return next;
  }, [expandedHierarchyIds, hierarchyGroupIds]);

  const hierarchyRows = useMemo(() => {
    if (!parentField) return null;
    const rows = flattenEntityTableHierarchyRows(
      filteredRecords,
      parentField,
      effectiveExpandedIds,
      entities,
      subgroupField,
      entity.id,
    );
    // Default tracker order: groups with the earliest overdue child come first.
    if (!sort && trackerOverdueList && !isSelfHierarchy) {
      return orderEntityTableHierarchyRowsByRecordIds(
        rows,
        filteredRecords,
        parentField,
      );
    }
    return rows;
  }, [
    effectiveExpandedIds,
    entities,
    entity.id,
    filteredRecords,
    isSelfHierarchy,
    parentField,
    sort,
    subgroupField,
    trackerOverdueList,
  ]);

  const hierarchyRootRows = useMemo(() => {
    if (!hierarchyRows) return null;
    if (isSelfHierarchy) {
      return hierarchyRows.filter(
        (row) => row.kind === "record" && row.depth === 0,
      );
    }
    return hierarchyRows.flatMap((row) =>
      row.kind === "group" && row.depth === 0 ? [row] : [],
    );
  }, [hierarchyRows, isSelfHierarchy]);

  const total = server
    ? hierarchyRootRows
      ? hierarchyRootRows.length
      : server.filteredCount
    : hierarchyRootRows
      ? hierarchyRootRows.length
      : filteredRecords.length;
  const totalPages =
    server && !hierarchyRows
      ? Math.max(1, Math.ceil(server.filteredCount / pageSize))
      : Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(effectivePage, totalPages);

  const pagedHierarchyRows = useMemo(() => {
    if (!hierarchyRows || !hierarchyRootRows) return null;
    const start = (currentPage - 1) * pageSize;
    const pagedRoots = new Set(
      hierarchyRootRows
        .slice(start, start + pageSize)
        .map((row) => (row.kind === "record" ? row.record.id : row.id)),
    );
    return hierarchyRows.filter((row) =>
      row.kind === "group"
        ? row.depth === 0
          ? pagedRoots.has(row.id)
          : pagedRoots.has(row.parentGroupId ?? "")
        : pagedRoots.has(row.rootGroupId),
    );
  }, [currentPage, hierarchyRootRows, hierarchyRows, pageSize]);

  const pagedRecords = pagedHierarchyRows
    ? pagedHierarchyRows.flatMap((row) =>
        row.kind === "record" ? [row.record] : [],
      )
    : server
      ? filteredRecords
      : filteredRecords.slice(
          (currentPage - 1) * pageSize,
          currentPage * pageSize,
        );

  const hierarchyMetaById = useMemo(() => {
    if (!pagedHierarchyRows) return null;
    const rowKey = (groupId: string, recordId: string) =>
      `${groupId}:${recordId}`;
    const groupStart = new Set<string>();
    const groupEnd = new Set<string>();

    if (isSelfHierarchy) {
      for (let i = 0; i < pagedHierarchyRows.length; i += 1) {
        const row = pagedHierarchyRows[i]!;
        if (row.kind !== "record" || row.depth === 0) continue;
        let hasPrevSibling = false;
        for (let j = i - 1; j >= 0; j -= 1) {
          const prev = pagedHierarchyRows[j]!;
          if (prev.kind !== "record") break;
          if (prev.depth < row.depth) break;
          if (prev.depth === row.depth && prev.groupId === row.groupId) {
            hasPrevSibling = true;
            break;
          }
        }
        let hasNextSibling = false;
        for (let j = i + 1; j < pagedHierarchyRows.length; j += 1) {
          const next = pagedHierarchyRows[j]!;
          if (next.kind !== "record") break;
          if (next.depth < row.depth) break;
          if (next.depth === row.depth && next.groupId === row.groupId) {
            hasNextSibling = true;
            break;
          }
        }
        const key = rowKey(row.groupId, row.record.id);
        if (!hasPrevSibling) groupStart.add(key);
        if (!hasNextSibling) groupEnd.add(key);
      }
    } else {
      for (let i = 0; i < pagedHierarchyRows.length; i += 1) {
        const row = pagedHierarchyRows[i]!;
        if (row.kind !== "group" || !effectiveExpandedIds.has(row.id)) continue;
        let start = -1;
        let end = i;
        for (let j = i + 1; j < pagedHierarchyRows.length; j += 1) {
          const next = pagedHierarchyRows[j]!;
          // Stop at next sibling-or-ancestor group (same or shallower depth).
          if (next.kind === "group" && next.depth <= row.depth) break;
          if (next.kind !== "record") continue;
          if (next.groupId !== row.id) continue;
          if (start < 0) start = j;
          end = j;
        }
        if (start > i) {
          const startRow = pagedHierarchyRows[start]!;
          if (startRow.kind === "record") {
            groupStart.add(rowKey(startRow.groupId, startRow.record.id));
          }
        }
        if (end > i) {
          const endRow = pagedHierarchyRows[end]!;
          if (endRow.kind === "record") {
            groupEnd.add(rowKey(endRow.groupId, endRow.record.id));
          }
        }
      }
    }

    const meta = new Map<
      string,
      {
        depth: number;
        hasChildren: boolean;
        childCount: number;
        expanded: boolean;
        inOpenGroup: boolean;
        isGroupStart: boolean;
        isGroupEnd: boolean;
        isGroup: boolean;
        groupId: string;
        groupLabel: string;
      }
    >();
    for (const row of pagedHierarchyRows) {
      if (row.kind === "group") {
        meta.set(`group:${row.id}`, {
          depth: row.depth,
          hasChildren: row.childCount > 0,
          childCount: row.childCount,
          expanded: effectiveExpandedIds.has(row.id),
          inOpenGroup: effectiveExpandedIds.has(row.id),
          isGroupStart: false,
          isGroupEnd: false,
          isGroup: true,
          groupId: row.id,
          groupLabel: row.label,
        });
        continue;
      }
      const key = rowKey(row.groupId, row.record.id);
      const childCount = row.childCount ?? 0;
      const expanded =
        isSelfHierarchy && childCount > 0
          ? effectiveExpandedIds.has(row.record.id)
          : false;
      meta.set(key, {
        depth: row.depth,
        hasChildren: childCount > 0,
        childCount,
        expanded,
        inOpenGroup: isSelfHierarchy ? row.depth > 0 || expanded : true,
        isGroupStart: groupStart.has(key),
        isGroupEnd: groupEnd.has(key),
        isGroup: false,
        groupId: row.groupId,
        groupLabel: "",
      });
    }
    return meta;
  }, [effectiveExpandedIds, isSelfHierarchy, pagedHierarchyRows]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  // Total record count (store/DB) to detect a filtered subset — async.
  const totalRecordCount = useAsyncValue(
    () => readVisibleEntityRecords(entity).then((rows) => rows.length),
    [entity],
  );

  if (tableColumns.length === 0) {
    return <FieldEmptyState title={title} />;
  }

  // Состояния серверной страницы (BF-03): загрузка и ошибка — вместо
  // пустого состояния «Пока нет записей».
  if (server?.isPending) {
    return <ServerPageSkeleton />;
  }
  if (server?.isError) {
    return <ServerPageError onRetry={() => server.refetch()} />;
  }

  const totalRecords = server
    ? server.totals.visible
    : (totalCount ??
      (totalRecordCount.status === "ready"
        ? totalRecordCount.value
        : records.length));
  const isFiltered = server
    ? server.totals.filtered !== server.totals.visible ||
      search.trim().length > 0 ||
      filterFields.some((field) => isEntityFilterActive(filters[field.id]))
    : records.length !== totalRecords ||
      search.trim().length > 0 ||
      filterFields.some((field) => isEntityFilterActive(filters[field.id]));
  const emptyMessage = isFiltered
    ? "Нет записей по выбранным фильтрам"
    : "Пока нет записей";
  const emptyHint = isFiltered
    ? "Измените поиск или сбросьте фильтры"
    : "Создайте первую запись — она появится в таблице";

  const totalColumns = tableColumns.filter((column) =>
    entityTableDisplayColumnIncludeInTotal(column),
  );
  const showTotalsRow = totalColumns.length > 0 && filteredRecords.length > 0;
  const columnTotals = showTotalsRow
    ? Object.fromEntries(
        totalColumns.map((column) => {
          const clientSum = filteredRecords.reduce(
            (sum, record) =>
              sum +
              (getEntityTableDisplayColumnNumber(
                valueContext,
                entity,
                record,
                column,
              ) ?? 0),
            0,
          );
          if (!server) return [column.id, clientSum];
          // Серверная сумма по всему отфильтрованному множеству; если ядро
          // не смогло посчитать (null) — клиентская по загруженным строкам.
          const fieldId = column.fields.find(
            (item) =>
              isEntityNumericFieldType(item.type) && item.includeInTotal,
          )?.id;
          const aggregate = fieldId
            ? server.aggregates[`total:${fieldId}`]
            : null;
          return [column.id, aggregate ?? clientSum];
        }),
      )
    : {};

  const columnMinWidths = tableColumns.map((column, index) => {
    const primary = column.fields[0];
    const listLabels =
      column.fields.length === 1 && primary?.type === "list"
        ? excludePaymentRegistryPaidStatusOptions(
            entity,
            primary,
            resolveEntityListFieldOptions(primary, entities),
          ).map((option) => option.name)
        : undefined;
    let width = getEntityTableHeaderMinWidth(column.label, {
      first: index === 0,
      numberLike: isEntityTableDisplayColumnNumeric(column),
      listLabels,
      sortable: true,
    });
    // Belonging tree: keep the name column wide enough for nested labels.
    if (index === 0 && (isSelfHierarchy || parentField)) {
      width = Math.max(width, HIERARCHY_NAME_COL_MIN_WIDTH);
    }
    return width;
  });
  const pageIds = pagedRecords.map((record) => record.id);
  const pageSelectedCount = pageIds.filter((id) => selectedSet.has(id)).length;
  const allPageSelected =
    pageIds.length > 0 && pageSelectedCount === pageIds.length;
  const somePageSelected = pageSelectedCount > 0 && !allPageSelected;
  const selectedCount = selectedIds.length;

  function toggleRecordSelected(recordId: string) {
    setSelectedIds((prev) =>
      prev.includes(recordId)
        ? prev.filter((id) => id !== recordId)
        : [...prev, recordId],
    );
  }

  function togglePageSelected() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const id of pageIds) next.delete(id);
      } else {
        for (const id of pageIds) next.add(id);
      }
      return [...next];
    });
  }

  const selectColWidth = massSelection ? ENTITY_TABLE_SELECT_WIDTH : 0;
  const fixedColsWidth = ENTITY_TABLE_ACTIONS_WIDTH + selectColWidth;
  const percentLayout = resolveEntityTableColumnLayout(
    tableColumns.map((column, index) => ({
      tableWidthPercent:
        draftColumnPercents?.[index] ??
        column.fields[0]?.tableWidthPercent ??
        null,
      minWidthPx: columnMinWidths[index] ?? 72,
    })),
    fixedColsWidth,
    dataAreaWidthPx,
  );

  function persistColumnPercents(percents: number[]) {
    const widths = tableColumns.flatMap((column, index) => {
      const fieldId = column.fields[0]?.id;
      const percent = percents[index];
      if (!fieldId || percent == null) return [];
      return [
        {
          fieldId,
          tableWidthPercent: clampEntityTableColumnPercent(percent),
        },
      ];
    });
    if (widths.length === 0) return;
    updateEntityTableColumnWidths(entity.id, widths);
  }

  function startColumnResize(
    columnIndex: number,
    event: ReactPointerEvent<HTMLDivElement>,
  ) {
    const table = tableRef.current;
    if (!table) return;
    const headerCells = table.querySelectorAll<HTMLTableCellElement>(
      "thead tr [data-entity-table-col]",
    );
    if (headerCells.length !== tableColumns.length) return;

    // Lock every column to its current pixel width, then change only one.
    const dataAreaWidth = Math.max(
      1,
      dataAreaWidthPx || getEntityTableDataAreaWidthPx(table, fixedColsWidth),
    );
    const resizeMinPercent = minEntityTableColumnPercent(
      ENTITY_TABLE_RESIZE_MIN_WIDTH_PX,
      dataAreaWidth,
    );
    const measuredWidths = [...headerCells].map(
      (cell) => cell.getBoundingClientRect().width,
    );
    const startPercents = measureEntityTableColumnPercents(
      measuredWidths,
      dataAreaWidth,
    ).map((percent) =>
      clampEntityTableColumnPercent(percent, resizeMinPercent),
    );
    const startWidthPx = measuredWidths[columnIndex] ?? 0;
    let currentPercents = startPercents;
    setDraftColumnPercents(startPercents);
    setResizingColumnIndex(columnIndex);

    const pointerId = event.pointerId;
    const target = event.currentTarget;
    const startX = event.clientX;

    try {
      target.setPointerCapture(pointerId);
    } catch {
      // ignore
    }

    const onMove = (moveEvent: PointerEvent) => {
      const nextPx = Math.max(
        ENTITY_TABLE_RESIZE_MIN_WIDTH_PX,
        startWidthPx + (moveEvent.clientX - startX),
      );
      const nextPercent = clampEntityTableColumnPercent(
        (nextPx / dataAreaWidth) * 100,
        resizeMinPercent,
      );
      if (currentPercents[columnIndex] === nextPercent) return;
      const next = [...currentPercents];
      next[columnIndex] = nextPercent;
      currentPercents = next;
      setDraftColumnPercents(next);
    };

    const onUp = () => {
      setResizingColumnIndex(null);
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        // already released
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      persistColumnPercents(currentPercents);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  // Legacy: prefer the name column (esp. with belonging nest) over equal split.
  const columnWidthWeights = columnMinWidths.map((width, index) =>
    index === 0 && (isSelfHierarchy || parentField) ? width * 1.55 : width,
  );
  const columnWeightSum = columnWidthWeights.reduce(
    (sum, weight) => sum + weight,
    0,
  );
  const tableWidthStyle = percentLayout.usesPercentLayout
    ? percentLayout.tableWidthStyle
    : ({
        width: `max(100%, ${
          columnMinWidths.reduce((sum, width) => sum + width, 0) +
          fixedColsWidth
        }px)`,
        minWidth:
          columnMinWidths.reduce((sum, width) => sum + width, 0) +
          fixedColsWidth,
      } as const);
  const bodyRows = pagedHierarchyRows;
  const isEmpty = bodyRows ? bodyRows.length === 0 : pagedRecords.length === 0;

  const tableHeader = (
    <>
      <colgroup>
        {massSelection ? (
          <col
            style={{
              width: ENTITY_TABLE_SELECT_WIDTH,
              minWidth: ENTITY_TABLE_SELECT_WIDTH,
            }}
          />
        ) : null}
        {tableColumns.map((column, index) => (
          <col
            key={column.id}
            style={
              percentLayout.usesPercentLayout
                ? percentLayout.colStyles[index]
                : {
                    width: `calc((100% - ${fixedColsWidth}px) * ${columnWidthWeights[index]} / ${columnWeightSum})`,
                    minWidth: columnMinWidths[index],
                  }
            }
          />
        ))}
        {percentLayout.spacerColStyle ? (
          <col aria-hidden style={percentLayout.spacerColStyle} />
        ) : null}
        <col
          style={{
            width: ENTITY_TABLE_ACTIONS_WIDTH,
            minWidth: ENTITY_TABLE_ACTIONS_WIDTH,
          }}
        />
      </colgroup>
      <TableHeader>
        <TableRow className="border-0 hover:bg-transparent">
          {massSelection ? (
            <TableHead
              className={cn(
                dataTableHeadClass,
                "w-11 min-w-11 max-w-11 px-2",
                isEmpty && "border-b-0",
              )}
            >
              <TableSelectCheckbox
                checked={allPageSelected}
                indeterminate={somePageSelected}
                disabled={pageIds.length === 0}
                aria-label={
                  allPageSelected
                    ? "Снять выбор со страницы"
                    : "Выбрать все на странице"
                }
                onChange={togglePageSelected}
              />
            </TableHead>
          ) : null}
          {tableColumns.map((column, index) => {
            const sortFieldId = column.fields[0]?.id ?? column.id;
            const direction =
              sort?.fieldId === sortFieldId ? sort.direction : null;
            const typeLabel =
              column.fields.length === 1 && column.fields[0]
                ? getEntityFieldTypeLabel(column.fields[0].type)
                : column.label;
            return (
              <TableHead
                key={column.id}
                data-entity-table-col={column.id}
                data-resizing={
                  resizingColumnIndex === index ? "true" : undefined
                }
                title={typeLabel}
                aria-sort={
                  direction === "asc"
                    ? "ascending"
                    : direction === "desc"
                      ? "descending"
                      : undefined
                }
                className={cn(
                  dataTableHeadClass,
                  "group/col overflow-visible",
                  index === 0 && !massSelection && "pl-3.5",
                  isEmpty && "border-b-0",
                  columnResizeMode && "select-none pr-3.5",
                  resizingColumnIndex === index && "z-20 bg-muted/70",
                )}
                style={
                  percentLayout.usesPercentLayout
                    ? percentLayout.colStyles[index]
                    : {
                        width: `calc((100% - ${fixedColsWidth}px) * ${columnWidthWeights[index]} / ${columnWeightSum})`,
                        minWidth: columnMinWidths[index],
                      }
                }
              >
                <button
                  type="button"
                  className={cn(
                    "group/sort inline-flex max-w-full items-center gap-1 truncate uppercase transition-colors hover:text-foreground",
                    direction && "text-foreground",
                  )}
                  onClick={() =>
                    setSort(getNextEntityRecordSort(sort, sortFieldId))
                  }
                >
                  <span className="truncate">{column.label}</span>
                  <SortIcon direction={direction} />
                </button>
                <EntityTableColumnResizeHandle
                  active={columnResizeMode}
                  resizing={resizingColumnIndex === index}
                  onResizeStart={(event) => startColumnResize(index, event)}
                />
              </TableHead>
            );
          })}
          {percentLayout.spacerColStyle ? (
            <TableHead
              aria-hidden
              className={cn(dataTableHeadClass, "p-0", isEmpty && "border-b-0")}
              style={percentLayout.spacerColStyle}
            />
          ) : null}
          <TableHead
            className={cn(dataTableActionsHeadClass, isEmpty && "border-b-0")}
          >
            Действия
          </TableHead>
        </TableRow>
      </TableHeader>
    </>
  );

  const widthSpacerCell = percentLayout.spacerColStyle ? (
    <TableCell
      aria-hidden
      className="p-0"
      style={percentLayout.spacerColStyle}
    />
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {hideFilters ? null : (
        <div className="shrink-0">
          <EntityBrowseFilters
            entity={entity}
            fields={filterFields}
            entities={entities}
            scopeRecords={server ? [] : records}
            facetValueIds={server?.facets}
            pageLabels={server ? server.labels : undefined}
            search={search}
            onSearchChange={setSearch}
            filters={filters}
            onFiltersChange={setFilters}
          />
        </div>
      )}

      {server && hierarchyRows && server.filteredCount > records.length ? (
        <ServerPageLimitPlate shown={records.length} />
      ) : null}

      {columnResizeMode ? (
        <p className="shrink-0 text-xs text-muted-foreground">
          Тяните правый край заголовка колонки. Остальные колонки сохраняют
          ширину; если сумма больше экрана — появится горизонтальный скролл.
        </p>
      ) : null}

      {massSelection && selectedCount > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2">
          <span className="text-sm text-muted-foreground">
            Выбрано:{" "}
            <span className="font-medium text-foreground tabular-nums">
              {selectedCount}
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setSelectedIds([])}
          >
            Снять выбор
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => setPendingBulkDelete(true)}
          >
            <Trash2 className="size-3.5" />
            Удалить
          </Button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {isEmpty ? (
          <div
            ref={tableScrollRef}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
          >
            <Table
              ref={tableRef}
              className={cn(
                "table-fixed text-[13px]",
                percentLayout.usesPercentLayout && "w-auto max-w-none",
              )}
              containerClassName="overflow-visible"
              style={tableWidthStyle}
            >
              {tableHeader}
            </Table>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center">
              <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Table2 className="size-4" aria-hidden />
              </span>
              <div className="flex flex-col gap-0.5">
                <p className="text-sm font-medium">{emptyMessage}</p>
                <p className="text-xs text-muted-foreground">{emptyHint}</p>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div
              ref={tableScrollRef}
              className="min-h-0 min-w-0 flex-1 overflow-auto"
            >
              <Table
                ref={tableRef}
                className={cn(
                  "table-fixed text-[13px]",
                  showTotalsRow && "h-full min-h-full",
                  percentLayout.usesPercentLayout && "w-auto max-w-none",
                )}
                containerClassName="h-full min-h-full overflow-visible"
                style={tableWidthStyle}
              >
                {tableHeader}
                <TableBody className="[&_tr:last-child]:border-b">
                  {(
                    bodyRows ??
                    pagedRecords.map((record) => ({
                      kind: "record" as const,
                      record,
                      groupId: "",
                      rootGroupId: "",
                      depth: 1 as const,
                    }))
                  ).map((row) => {
                    if (row.kind === "group") {
                      const expanded = effectiveExpandedIds.has(row.id);
                      const isSubgroup = row.depth === 1;
                      const rootGroupId = isSubgroup
                        ? (row.parentGroupId ?? "")
                        : row.id;
                      const groupChildRecords = filteredRecords.filter(
                        (record) => {
                          if (!parentField) return false;
                          if (row.depth === 0) {
                            return parseEntityTableParentGroupIds(
                              parentField,
                              record.values[parentField.id],
                            ).includes(row.valueId);
                          }
                          const parentId = row.parentGroupId ?? "";
                          if (
                            !parseEntityTableParentGroupIds(
                              parentField,
                              record.values[parentField.id],
                            ).includes(parentId)
                          ) {
                            return false;
                          }
                          if (!subgroupField) return true;
                          if (
                            isEntityTableRelationGroupsNestedSubgroup(
                              parentField,
                              subgroupField,
                            )
                          ) {
                            return parseEntityTableRelationGroupsNestedIds(
                              record.values[subgroupField.id],
                              parentId,
                            ).includes(row.valueId);
                          }
                          return parseEntityTableParentGroupIds(
                            subgroupField,
                            record.values[subgroupField.id],
                          ).includes(row.valueId);
                        },
                      );
                      const nestedSubtaskCount = nestedTarget
                        ? groupChildRecords.reduce(
                            (sum, host) =>
                              sum + (nestedChildCountByHost.get(host.id) ?? 0),
                            0,
                          )
                        : 0;
                      const subtaskCount =
                        nestedSubtaskCount > 0
                          ? nestedSubtaskCount
                          : row.childCount;
                      const subgroupTarget =
                        isSubgroup && subgroupField
                          ? resolveEntityTableHierarchyGroupRecord(
                              subgroupField,
                              row.valueId,
                              entities,
                              subgroupRelationGroupsDepth,
                            )
                          : null;
                      const managerField = subgroupTarget
                        ? findEntityManagerUserField(subgroupTarget.entity)
                        : null;
                      const managerUserId = managerField
                        ? parseEntityRelationIds(
                            subgroupTarget!.record.values[managerField.id],
                          )[0]
                        : null;
                      const managerName = managerUserId
                        ? getSystemUserName(entities, managerUserId)
                        : null;
                      const fieldSums = Object.fromEntries(
                        tableColumns.map((column) => {
                          if (!isEntityTableDisplayColumnNumeric(column)) {
                            return [column.id, null as number | null];
                          }
                          let sum = 0;
                          let has = false;
                          for (const record of groupChildRecords) {
                            const value = getEntityTableDisplayColumnNumber(
                              valueContext,
                              entity,
                              record,
                              column,
                            );
                            if (value == null) continue;
                            sum += value;
                            has = true;
                          }
                          return [column.id, has ? sum : null];
                        }),
                      );

                      const toggleExpand = () => {
                        setExpandedHierarchyIds((prev) => {
                          const next = new Set(prev);
                          if (expanded) next.delete(row.id);
                          else next.add(row.id);
                          return next;
                        });
                      };

                      const nameCell = (
                        <div
                          className={cn(
                            "flex min-w-0 items-center gap-1.5",
                            isSubgroup && "pl-9",
                          )}
                        >
                          <button
                            type="button"
                            className={cn(
                              "relative z-[1] inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-xs transition-colors hover:bg-muted hover:text-foreground",
                              expanded && "border-transparent bg-foreground/5",
                              isSubgroup && "size-5 border-border/60",
                            )}
                            aria-label={expanded ? "Свернуть" : "Развернуть"}
                            aria-expanded={expanded}
                            onClick={toggleExpand}
                          >
                            {expanded ? (
                              <ChevronDown className="size-3.5" />
                            ) : (
                              <ChevronRight className="size-3.5" />
                            )}
                          </button>
                          <div className="min-w-0 flex-1">
                            <div
                              className={cn(
                                "min-w-0 truncate",
                                isSubgroup ? "text-[12.5px]" : "text-sm",
                              )}
                            >
                              {row.label}
                            </div>
                            {isSubgroup && (managerName || subtaskCount > 0) ? (
                              <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-normal text-muted-foreground">
                                {managerName ? (
                                  <span
                                    className="truncate"
                                    title={`Руководитель: ${managerName}`}
                                  >
                                    Рук.:{" "}
                                    <span className="text-foreground/80">
                                      {managerName}
                                    </span>
                                  </span>
                                ) : null}
                                <span
                                  className="shrink-0 tabular-nums"
                                  title="Подзадачи в отделе"
                                >
                                  {subtaskCount}{" "}
                                  {pluralRu(
                                    subtaskCount,
                                    "подзадача",
                                    "подзадачи",
                                    "подзадач",
                                  )}
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );

                      const actionsCell = (
                        <TableCell className="w-[7.5rem] min-w-[7.5rem] max-w-[7.5rem] px-2 py-1.5 text-right">
                          <div
                            className="inline-flex items-center justify-end gap-1"
                            onClick={(event) => event.stopPropagation()}
                          >
                            <span
                              className={cn(
                                "px-0.5 text-[11px] font-medium tabular-nums",
                                isSubgroup
                                  ? "text-muted-foreground/80"
                                  : "text-muted-foreground",
                              )}
                              title={
                                isSubgroup
                                  ? "Записей в подгруппе"
                                  : "Записей в группе"
                              }
                            >
                              {row.childCount}
                            </span>
                            {onCreateChildRecord && parentField ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-foreground"
                                aria-label="Добавить запись в группу"
                                title="Добавить запись в группу"
                                onClick={() => {
                                  setExpandedHierarchyIds((prev) => {
                                    const next = new Set(prev);
                                    next.add(row.id);
                                    if (rootGroupId) next.add(rootGroupId);
                                    return next;
                                  });
                                  onCreateChildRecord(
                                    rootGroupId,
                                    isSubgroup ? row.valueId : undefined,
                                  );
                                }}
                              >
                                <Plus className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      );

                      return (
                        <TableRow
                          key={`group:${row.id}`}
                          className={cn(
                            "border-border/70",
                            isSubgroup ? "bg-background" : "bg-muted/70",
                            expanded
                              ? "border-b-transparent"
                              : "border-b-border/70",
                          )}
                        >
                          {massSelection ? (
                            <TableCell className="w-11 min-w-11 max-w-11 px-2 py-1.5" />
                          ) : null}
                          {isSubgroup ? (
                            <>
                              {tableColumns.map((column, index) => {
                                const sum = fieldSums[column.id];
                                return (
                                  <TableCell
                                    key={column.id}
                                    className={cn(
                                      "relative min-w-0 px-3 py-1.5 font-medium text-muted-foreground",
                                      index === 0 && "overflow-visible",
                                    )}
                                  >
                                    {index === 0 ? (
                                      <>
                                        <HierarchyTreeGuides
                                          isFirst={false}
                                          isLast={!expanded}
                                          depth={1}
                                        />
                                        {nameCell}
                                      </>
                                    ) : sum != null ? (
                                      <span
                                        className="block truncate tabular-nums text-foreground/85"
                                        title={formatEntityDecimalTotal(sum)}
                                      >
                                        {formatEntityDecimalTotal(sum)}
                                      </span>
                                    ) : (
                                      <span className="text-muted-foreground/50">
                                        —
                                      </span>
                                    )}
                                  </TableCell>
                                );
                              })}
                              {widthSpacerCell}
                              {actionsCell}
                            </>
                          ) : (
                            <>
                              <TableCell
                                colSpan={Math.max(tableColumns.length, 1)}
                                className="relative min-w-0 px-3 py-2 font-semibold text-foreground"
                              >
                                {nameCell}
                              </TableCell>
                              {widthSpacerCell}
                              {actionsCell}
                            </>
                          )}
                        </TableRow>
                      );
                    }

                    const record = row.record;
                    const rowKey = `${row.groupId}:${record.id}`;
                    const rowSelected = selectedSet.has(record.id);
                    const hierarchyMeta = hierarchyMetaById?.get(rowKey);
                    const hierarchyDepth = hierarchyMeta?.depth ?? 0;
                    const hierarchyHasChildren =
                      hierarchyMeta?.hasChildren === true;
                    const hierarchyExpanded = hierarchyMeta?.expanded === true;
                    const hierarchyInOpenGroup =
                      hierarchyMeta?.inOpenGroup === true;
                    const hierarchyIsGroupStart =
                      hierarchyMeta?.isGroupStart === true;
                    const hierarchyIsGroupEnd =
                      hierarchyMeta?.isGroupEnd === true;
                    /** Inset separators so they don't cut through tree guides. */
                    const hierarchySepInset =
                      hierarchyInOpenGroup &&
                      !hierarchyIsGroupEnd &&
                      !(isSelfHierarchy && hierarchyExpanded);
                    const hierarchyPadPx =
                      hierarchyContentPadPx(hierarchyDepth);
                    const recordOverdue =
                      trackerOverdueList &&
                      isTaskRecordOverdue(entity, record, {
                        entities: valueContext.entities,
                        today: valueContext.today,
                      });
                    const hasOverdueSubtask =
                      trackerOverdueList &&
                      !recordOverdue &&
                      hostsWithOverdueSubtasks.has(record.id);
                    const toggleRecordExpand = () => {
                      setExpandedHierarchyIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(record.id)) next.delete(record.id);
                        else next.add(record.id);
                        return next;
                      });
                    };
                    return (
                      <TableRow
                        key={rowKey}
                        className={cn(
                          "border-border/70",
                          hierarchyInOpenGroup && "overflow-visible",
                          recordOverdue && "bg-destructive/[0.04]",
                          rowSelected && "bg-primary/5",
                          onOpenRecord && "cursor-pointer hover:bg-muted/35",
                          rowSelected && onOpenRecord && "hover:bg-primary/8",
                          hierarchySepInset && "border-b-transparent",
                        )}
                        onClick={
                          onOpenRecord ? () => onOpenRecord(record) : undefined
                        }
                      >
                        {massSelection ? (
                          <TableCell
                            className={cn(
                              "w-11 min-w-11 max-w-11 px-2 py-1.5",
                              hierarchySepInset && "border-b border-border/50",
                            )}
                          >
                            <TableSelectCheckbox
                              checked={rowSelected}
                              aria-label={
                                rowSelected ? "Снять выбор" : "Выбрать запись"
                              }
                              onChange={() => toggleRecordSelected(record.id)}
                            />
                          </TableCell>
                        ) : null}
                        {tableColumns.map((column, index) => {
                          const resolvedField =
                            resolveEntityTableDisplayColumnField(
                              valueContext,
                              entity,
                              record,
                              column,
                            ) ?? column.fields[0];
                          if (!resolvedField) {
                            return (
                              <TableCell
                                key={column.id}
                                className="min-w-0 px-3 py-2 text-muted-foreground/50"
                              >
                                —
                              </TableCell>
                            );
                          }
                          const field = resolvedField;
                          const schemaEntity =
                            getEntityForRecord(entity.id, record) ?? entity;
                          const schemaField =
                            schemaEntity.fields.find(
                              (item) => item.id === field.id,
                            ) ?? field;
                          const raw = isEntityComputedListField(schemaField)
                            ? (getRecordFieldIds(
                                valueContext,
                                schemaEntity,
                                record,
                                schemaField,
                              )[0] ?? "")
                            : record.values[field.id];
                          const cellTitle = formatRecordFieldValue(
                            valueContext,
                            schemaEntity,
                            record,
                            schemaField,
                          );
                          const contactHref =
                            field.type === "phone" || field.type === "email"
                              ? getEntityContactHref(field.type, raw)
                              : field.type === "url"
                                ? getEntityUrlHref(raw)
                                : null;
                          const relationTargetId =
                            field.type === "relation"
                              ? getEntityRelationTargetId(field)
                              : null;
                          const relationIds =
                            field.type === "relation"
                              ? parseEntityRelationIds(raw)
                              : [];
                          const canOpenRelation =
                            field.type === "relation" &&
                            Boolean(relationTargetId) &&
                            relationIds.length > 0 &&
                            cellTitle !== "—" &&
                            onOpenRelation != null;
                          const relationTarget =
                            relationTargetId != null
                              ? (entities.find(
                                  (item) => item.id === relationTargetId,
                                ) ?? null)
                              : null;
                          const listPresentation =
                            field.type === "list"
                              ? resolveEntityListFieldPresentation(
                                  field,
                                  entities,
                                )
                              : null;

                          return (
                            <TableCell
                              key={column.id}
                              className={cn(
                                "min-w-0 px-3 py-2 text-foreground/90",
                                index === 0 &&
                                  (hierarchyDepth > 0 ||
                                    (isSelfHierarchy && hierarchyHasChildren))
                                  ? "relative overflow-visible font-medium text-foreground"
                                  : "overflow-hidden",
                                index === 0 && "font-medium text-foreground",
                                // Keep a clear gap from the left grid line (incl. belonging roots).
                                index === 0 &&
                                  !massSelection &&
                                  hierarchyDepth === 0 &&
                                  "pl-3.5",
                                hierarchySepInset &&
                                  !(index === 0 && hierarchyDepth > 0) &&
                                  "border-b border-border/50",
                              )}
                              title={
                                field.type === "list" ||
                                field.type === "relation" ||
                                field.type === "file" ||
                                (field.type === "boolean" &&
                                  field.booleanInline) ||
                                contactHref
                                  ? undefined
                                  : cellTitle
                              }
                            >
                              {index === 0 && hierarchyDepth > 0 ? (
                                <>
                                  <HierarchyTreeGuides
                                    isFirst={hierarchyIsGroupStart}
                                    isLast={hierarchyIsGroupEnd}
                                    depth={hierarchyDepth}
                                  />
                                  {hierarchySepInset ? (
                                    <div
                                      aria-hidden
                                      className="pointer-events-none absolute right-0 bottom-0 h-px bg-border/50"
                                      style={{ left: hierarchyPadPx }}
                                    />
                                  ) : null}
                                </>
                              ) : null}
                              <div
                                className={cn(
                                  "min-w-0",
                                  index === 0 &&
                                    (hierarchyDepth > 0 ||
                                      (isSelfHierarchy &&
                                        hierarchyHasChildren)) &&
                                    "overflow-hidden",
                                  index === 0 &&
                                    (isSelfHierarchy ||
                                      recordOverdue ||
                                      hasOverdueSubtask) &&
                                    "flex items-center gap-1.5",
                                )}
                                style={
                                  index === 0 && hierarchyPadPx > 0
                                    ? { paddingLeft: hierarchyPadPx }
                                    : undefined
                                }
                              >
                                {index === 0 &&
                                isSelfHierarchy &&
                                hierarchyHasChildren ? (
                                  <button
                                    type="button"
                                    className={cn(
                                      "relative z-[1] inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-xs transition-colors hover:bg-muted hover:text-foreground",
                                      hierarchyExpanded &&
                                        "border-transparent bg-foreground/5",
                                    )}
                                    aria-label={
                                      hierarchyExpanded
                                        ? "Свернуть"
                                        : "Развернуть"
                                    }
                                    aria-expanded={hierarchyExpanded}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      toggleRecordExpand();
                                    }}
                                  >
                                    {hierarchyExpanded ? (
                                      <ChevronDown className="size-3" />
                                    ) : (
                                      <ChevronRight className="size-3" />
                                    )}
                                  </button>
                                ) : null}
                                <div
                                  className={cn(
                                    "min-w-0",
                                    index === 0 &&
                                      isSelfHierarchy &&
                                      "min-w-0 flex-1 overflow-hidden",
                                  )}
                                >
                                  {field.type === "boolean" &&
                                  field.booleanInline ? (
                                    <div
                                      className="flex items-center"
                                      onClick={(event) =>
                                        event.stopPropagation()
                                      }
                                      onPointerDown={(event) =>
                                        event.stopPropagation()
                                      }
                                    >
                                      <Switch
                                        checked={raw === "true"}
                                        disabled={
                                          !canField(
                                            role,
                                            entity.id,
                                            field.id,
                                            "edit",
                                          ) ||
                                          !(canMutateRecord?.(record) ?? true)
                                        }
                                        aria-label={getEntityFieldDisplayName(
                                          field,
                                        )}
                                        onCheckedChange={(checked) => {
                                          if (
                                            !canField(
                                              role,
                                              entity.id,
                                              field.id,
                                              "edit",
                                            )
                                          ) {
                                            return;
                                          }
                                          const values = applyEntityFieldValue(
                                            entity,
                                            record.values,
                                            field.id,
                                            checked ? "true" : "false",
                                            entities,
                                          );
                                          void updateEntityRecord(
                                            entity.id,
                                            record.id,
                                            values,
                                          );
                                        }}
                                      />
                                    </div>
                                  ) : field.type === "list" &&
                                    listPresentation &&
                                    !listPresentation.listFixed &&
                                    !isEntityComputedListField(schemaField) &&
                                    canField(
                                      role,
                                      entity.id,
                                      field.id,
                                      "edit",
                                    ) &&
                                    (canMutateRecord?.(record) ?? true) ? (
                                    <div
                                      className="w-full min-w-0"
                                      onClick={(event) =>
                                        event.stopPropagation()
                                      }
                                      onPointerDown={(event) =>
                                        event.stopPropagation()
                                      }
                                    >
                                      {(() => {
                                        const parentField =
                                          getEntityListParentField(
                                            entity,
                                            field,
                                          );
                                        const parentValue = parentField
                                          ? record.values[parentField.id]
                                          : undefined;
                                        const visibleOptions =
                                          excludePaymentRegistryPaidStatusOptions(
                                            entity,
                                            field,
                                            getVisibleListOptions(
                                              field,
                                              parentValue,
                                              parentField,
                                              entities,
                                            ),
                                          );
                                        const selectableOptions =
                                          filterSelectableListOptions(
                                            visibleOptions,
                                            getSelectableStageOptionIds({
                                              entityId: entity.id,
                                              field,
                                              currentOptionId: raw ?? "",
                                              values: record.values,
                                              pendingTasks:
                                                pendingTasksByRecord.get(
                                                  record.id,
                                                ) ?? [],
                                            }),
                                          );
                                        const listDisabled =
                                          parentField != null &&
                                          parseEntityListValueIds(parentValue)
                                            .length === 0;
                                        return (
                                          <ListSelect
                                            size="sm"
                                            variant="plain"
                                            options={selectableOptions}
                                            value={raw ?? ""}
                                            allowEmpty={!field.required}
                                            allowOther={
                                              field.listAllowOther &&
                                              !listPresentation.listMultiple
                                            }
                                            multiple={
                                              listPresentation.listMultiple
                                            }
                                            showColors={
                                              listPresentation.listUseColors
                                            }
                                            disabled={listDisabled}
                                            aria-label={
                                              field.name.trim() || "Список"
                                            }
                                            onChange={(next) => {
                                              void requestListChange(
                                                entity,
                                                record,
                                                field,
                                                next,
                                              );
                                            }}
                                          />
                                        );
                                      })()}
                                    </div>
                                  ) : field.type === "list" &&
                                    listPresentation ? (
                                    <ListValueDisplay
                                      options={(() => {
                                        const parentField =
                                          getEntityListParentField(
                                            entity,
                                            field,
                                          );
                                        return getVisibleListOptions(
                                          field,
                                          parentField
                                            ? record.values[parentField.id]
                                            : undefined,
                                          parentField,
                                          entities,
                                        );
                                      })()}
                                      value={raw}
                                      multiple={listPresentation.listMultiple}
                                      showColors={
                                        listPresentation.listUseColors
                                      }
                                    />
                                  ) : field.type === "relation" &&
                                    relationIds.length > 0 ? (
                                    (() => {
                                      const primaryId = relationIds[0]!;
                                      const primaryLabel =
                                        resolveRelationRecordLabel(
                                          relationTarget,
                                          primaryId,
                                          entities,
                                          valueContext,
                                        ) ?? "Без названия";
                                      const extraCount = relationIds.length - 1;
                                      const fullTitle =
                                        cellTitle === "—"
                                          ? undefined
                                          : cellTitle;
                                      return (
                                        <div
                                          className="flex min-w-0 items-center gap-1.5"
                                          title={fullTitle}
                                          onClick={(event) =>
                                            event.stopPropagation()
                                          }
                                          onPointerDown={(event) =>
                                            event.stopPropagation()
                                          }
                                        >
                                          {canOpenRelation ? (
                                            <RecordLink
                                              entityId={relationTargetId!}
                                              recordId={primaryId}
                                              onNavigate={() =>
                                                onOpenRelation(
                                                  relationTargetId!,
                                                  primaryId,
                                                )
                                              }
                                              className="min-w-0 truncate font-medium text-primary underline-offset-2 hover:underline"
                                            >
                                              {primaryLabel}
                                            </RecordLink>
                                          ) : (
                                            <span className="min-w-0 truncate">
                                              {primaryLabel}
                                            </span>
                                          )}
                                          {extraCount > 0 ? (
                                            <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] leading-none font-semibold text-muted-foreground tabular-nums">
                                              +{extraCount}
                                            </span>
                                          ) : null}
                                        </div>
                                      );
                                    })()
                                  ) : contactHref ? (
                                    <a
                                      href={contactHref}
                                      className="block cursor-default truncate font-medium text-primary underline-offset-2 hover:underline"
                                      title={cellTitle}
                                      onClick={(event) =>
                                        event.stopPropagation()
                                      }
                                      onPointerDown={(event) =>
                                        event.stopPropagation()
                                      }
                                      {...(field.type === "url"
                                        ? {
                                            target: "_blank",
                                            rel: "noopener noreferrer",
                                          }
                                        : {})}
                                    >
                                      {cellTitle}
                                    </a>
                                  ) : isRecordValueDecorated(field, entity) ? (
                                    index === 0 && onOpenRecord ? (
                                      <RecordLink
                                        entityId={entity.id}
                                        recordId={record.id}
                                        onNavigate={() => onOpenRecord(record)}
                                        onClick={(event) =>
                                          event.stopPropagation()
                                        }
                                        className="block min-w-0"
                                      >
                                        <RecordValue
                                          ctx={valueContext}
                                          entity={entity}
                                          record={record}
                                          field={field}
                                          className={cn(
                                            "text-[13px]",
                                            cellTitle !== "—"
                                              ? resolveDdsAmountToneClass(
                                                  schemaEntity,
                                                  record,
                                                  schemaField,
                                                )
                                              : null,
                                          )}
                                        />
                                      </RecordLink>
                                    ) : (
                                      <RecordValue
                                        ctx={valueContext}
                                        entity={entity}
                                        record={record}
                                        field={field}
                                        className={cn(
                                          "text-[13px]",
                                          cellTitle !== "—"
                                            ? resolveDdsAmountToneClass(
                                                schemaEntity,
                                                record,
                                                schemaField,
                                              )
                                            : null,
                                        )}
                                      />
                                    )
                                  ) : index === 0 && onOpenRecord ? (
                                    <RecordLink
                                      entityId={entity.id}
                                      recordId={record.id}
                                      onNavigate={() => onOpenRecord(record)}
                                      onClick={(event) =>
                                        event.stopPropagation()
                                      }
                                      className={cn(
                                        "block truncate",
                                        cellTitle !== "—"
                                          ? resolveDdsAmountToneClass(
                                              schemaEntity,
                                              record,
                                              schemaField,
                                            )
                                          : null,
                                      )}
                                    >
                                      {cellTitle}
                                    </RecordLink>
                                  ) : (
                                    <span
                                      className={cn(
                                        "block truncate",
                                        cellTitle !== "—"
                                          ? resolveDdsAmountToneClass(
                                              schemaEntity,
                                              record,
                                              schemaField,
                                            )
                                          : null,
                                      )}
                                    >
                                      {cellTitle}
                                    </span>
                                  )}
                                </div>
                                {index === 0 && hasOverdueSubtask ? (
                                  <TaskOverdueChip kind="hasOverdueSubtask" />
                                ) : null}
                              </div>
                            </TableCell>
                          );
                        })}
                        {widthSpacerCell}
                        <TableCell
                          className={cn(
                            "w-[7.5rem] min-w-[7.5rem] max-w-[7.5rem] px-2 py-1.5 text-right",
                            hierarchySepInset && "border-b border-border/50",
                          )}
                        >
                          <div
                            className="inline-flex items-center justify-end gap-0"
                            onClick={(event) => event.stopPropagation()}
                          >
                            {isSelfHierarchy &&
                            onCreateChildRecord &&
                            parentField ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-foreground"
                                aria-label="Добавить дочернюю запись"
                                title="Добавить дочернюю запись"
                                onClick={() => {
                                  setExpandedHierarchyIds((prev) => {
                                    const next = new Set(prev);
                                    next.add(record.id);
                                    return next;
                                  });
                                  onCreateChildRecord(record.id);
                                }}
                              >
                                <Plus className="size-3.5" />
                              </Button>
                            ) : null}
                            {hierarchyHasChildren && isSelfHierarchy ? (
                              <span
                                className="px-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                                title="Дочерних записей"
                              >
                                {hierarchyMeta?.childCount ?? 0}
                              </span>
                            ) : null}
                            {showRegistrySplit &&
                            (canMutateRecord?.(record) ?? true) ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-foreground"
                                aria-label="Дробление"
                                title="Дробление"
                                onClick={() => setSplitRecord(record)}
                              >
                                <Scissors className="size-3.5" />
                              </Button>
                            ) : null}
                            {onEditRecord &&
                            (canMutateRecord?.(record) ?? true) ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-foreground"
                                aria-label="Редактировать запись"
                                onClick={() => onEditRecord(record)}
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                            ) : null}
                            {canDelete &&
                            (canMutateRecord?.(record) ?? true) ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-foreground hover:text-destructive"
                                aria-label="Удалить запись"
                                onClick={() => setPendingDelete(record)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {showTotalsRow ? (
                    <TableRow
                      aria-hidden
                      className="border-0 hover:bg-transparent"
                      style={{ height: "100%" }}
                    >
                      <TableCell
                        colSpan={
                          tableColumns.length +
                          1 +
                          (massSelection ? 1 : 0) +
                          (percentLayout.spacerColStyle ? 1 : 0)
                        }
                        className="border-0 p-0"
                      />
                    </TableRow>
                  ) : null}
                </TableBody>
                {showTotalsRow ? (
                  <TableFooter className={dataTableFooterClass}>
                    <TableRow className="h-9 hover:bg-transparent">
                      {massSelection ? (
                        <TableCell className="w-11 min-w-11 max-w-11 px-2 py-0" />
                      ) : null}
                      {tableColumns.map((column, index) => {
                        const isTotalColumn =
                          entityTableDisplayColumnIncludeInTotal(column);
                        const totalDecimals = column.fields
                          .filter(
                            (field) =>
                              field.includeInTotal &&
                              (field.type === "number" ||
                                field.type === "numberSum" ||
                                field.type === "formula" ||
                                field.type === "rollup" ||
                                field.type === "timeHours" ||
                                field.type === "relatedTimeHours"),
                          )
                          .reduce(
                            (max, field) =>
                              Math.max(
                                max,
                                getEntityFieldFractionDigits(field),
                              ),
                            0,
                          );
                        const totalValue = isTotalColumn
                          ? formatEntityDecimalTotal(
                              columnTotals[column.id] ?? 0,
                              totalDecimals,
                            )
                          : null;

                        return (
                          <TableCell
                            key={column.id}
                            className={cn(
                              dataTableFootClass,
                              index === 0 &&
                                !massSelection &&
                                "pl-3.5 font-medium text-foreground",
                              index === 0 &&
                                massSelection &&
                                "font-medium text-foreground",
                            )}
                          >
                            {index === 0 ? (
                              isTotalColumn ? (
                                <span className="flex h-full min-w-0 items-center gap-1.5">
                                  <span className="shrink-0 text-[11px] font-semibold tracking-wide text-foreground/65 uppercase">
                                    Итог
                                  </span>
                                  <span className="block min-w-0 truncate font-normal">
                                    {totalValue}
                                  </span>
                                </span>
                              ) : (
                                <span className="text-[11px] font-semibold tracking-wide text-foreground/65 uppercase">
                                  Итог
                                </span>
                              )
                            ) : isTotalColumn ? (
                              <span className="block truncate">
                                {totalValue}
                              </span>
                            ) : (
                              <span className="text-muted-foreground/50">
                                —
                              </span>
                            )}
                          </TableCell>
                        );
                      })}
                      {widthSpacerCell}
                      <TableCell className={dataTableActionsFootClass} />
                    </TableRow>
                  </TableFooter>
                ) : null}
              </Table>
            </div>

            <TablePagination
              page={currentPage}
              pageSize={pageSize}
              pageSizes={ENTITY_TABLE_PAGE_SIZES}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                if (isEntityTablePageSize(size)) setPageSize(size);
              }}
            />
          </>
        )}
      </div>

      <PaymentRegistrySplitDialog
        open={splitRecord != null}
        onOpenChange={(open) => {
          if (!open) setSplitRecord(null);
        }}
        entity={entity}
        record={splitRecord}
        readOnly={!canUpdate}
      />

      <RecordDeleteConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        entityId={entity.id}
        recordIds={pendingDelete ? [pendingDelete.id] : []}
        title="Удалить запись?"
        description={
          pendingDelete
            ? `Вы уверены, что хотите удалить ${getRecordTitle(valueContext, entity, pendingDelete)}? Это действие нельзя отменить.`
            : "Вы уверены, что хотите удалить эту запись? Это действие нельзя отменить."
        }
        confirmLabel="Удалить"
        onConfirm={async () => {
          if (!canDelete || !pendingDelete) return;
          const deletedId = pendingDelete.id;
          await removeEntityRecord(entity.id, deletedId);
          setSelectedIds((prev) => prev.filter((id) => id !== deletedId));
        }}
      />

      <RecordDeleteConfirmDialog
        open={pendingBulkDelete}
        onOpenChange={setPendingBulkDelete}
        entityId={entity.id}
        recordIds={selectedIds}
        title="Удалить выбранные записи?"
        description={`Вы уверены, что хотите удалить ${selectedCount} ${pluralRu(selectedCount, "запись", "записи", "записей")}? Это действие нельзя отменить.`}
        confirmLabel="Удалить"
        onConfirm={async () => {
          if (!canDelete) return;
          const ids = [...selectedIds];
          // DB-first: delete what we can; keep rows that failed still selected.
          const deleted: string[] = [];
          for (const id of ids) {
            try {
              await removeEntityRecord(entity.id, id);
              deleted.push(id);
            } catch {
              // Persist error already surfaced via entity store status.
            }
          }
          setSelectedIds((prev) => prev.filter((id) => !deleted.includes(id)));
        }}
      />

      {listChangeDialog}
    </div>
  );
}

export function AddRecordButton({
  onClick,
  label = "Добавить",
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button type="button" className="shrink-0" onClick={onClick}>
      <Plus />
      {label}
    </Button>
  );
}
