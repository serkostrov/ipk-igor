import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Link2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { RecordLink } from "@/shared/ui/app-location-link";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { RecordDeleteConfirmDialog } from "./RecordDeleteConfirmDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { TreeBranchGuides } from "@/shared/ui/tree-branch-guides";
import {
  createEntityRecordsWithUserSpawn,
  updateEntityRecord,
  updateEntityTableColumnWidths,
  encodeEntityTableParentValue,
  entityRelationIncludesId,
  entityTableDisplayColumnIncludeInTotal,
  flattenEntityTableHierarchyRows,
  orderEntityTableHierarchyRowsByRecordIds,
  flattenEntityTableNestedRows,
  isEntityTableSelfHierarchyField,
  formatEntityDecimalTotal,
  formatRecordFieldValue,
  ENTITY_FIELD_GROUP_COLUMNS,
  getEntityFieldDisplayName,
  getEntityRecordById,
  getEntityRecordsByIds,
  getEntityRecordTitle,
  getEntityTableDisplayColumnNumber,
  getEntityTableFields,
  isEntityFieldGroupTitleHidden,
  isEntityFieldVisibleByConditions,
  isEntityFieldVisibleOnRecord,
  isEntityInternal,
  isEntityTableDisplayColumnNumeric,
  isEntityTableRelationGroupsNestedSubgroup,
  groupEntityFields,
  isEntityNameField,
  isEntityParentLinkField,
  isEntitySubEntity,
  isRecordValueDecorated,
  ListValueDisplay,
  PRIMARY_ENTITY_FIELD_GROUP,
  normalizeEntityRecordColumns,
  normalizeEntityRecordsDisplay,
  parseEntityRelationIds,
  removeEntityRecord,
  resolveEntityListFieldOptions,
  resolveEntityListFieldPresentation,
  resolveEntityTableDisplayColumnField,
  resolveEntityTableNestedTarget,
  resolveEntityTableParentField,
  resolveEntityTableSubgroupField,
  resolveEntityTabParentLinkFieldIds,
  resolveRecordValueOpenTargets,
  RecordValue,
  serializeEntityRelationIds,
  filterDeptCalculationRecordsForAssignee,
  useCurrentUserRecordId,
  useEntityConfig,
  useErOptions,
  useErRecord,
  canCreateFromTaskMeetingTab,
  finalizeTaskMeetingLinkedCreate,
  isMeetingEntity,
  isTaskMeetingCreateOnlyTab,
  isTaskMeetingTracker,
  isTaskOverdueSubjectEntity,
  isTaskRecordOverdue,
  recordBelongsToTaskMeetingTab,
  sortTaskRecordsByOverdue,
  TaskOverdueChip,
  taskMeetingTabPresets,
  toEntityRecord,
  viewerMayEditProjectTaskRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityTab,
  type EntityTableDisplayColumn,
  type EntityTableHierarchyRow,
  type EntityValueContext,
  type ErRelationFilter,
} from "@/entities/entity";
import {
  collectLinkedTabRecordIds,
  collectRecordsLinkedToParent,
  fetchAutomationTasks,
  resolveLinkedTabParentLinkFieldId,
  type AutomationTask,
} from "@/entities/automation";
import { useSessionUser } from "@/entities/session";
import {
  canEntity,
  canField,
  isAdminRole,
  readVisibleEntityRecords,
  useCanSettingsTab,
  useCurrentRole,
  useDisplayValueContext,
  type Role,
} from "@/entities/access";
import { getSessionUser } from "@/entities/session";
import {
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  isTkpDepartmentHeadRole,
  isTkpLeadGipRole,
  isDeptCalculationsHardReadOnly,
  resolveDeptCalcTabEditGrant,
  roleCanEditDeptCalculations,
  type DeptCalcTabEditGrant,
  type PlanLinkItem,
  TkpReviewHardcodeSlot,
  excludePaymentRegistryPaidStatusOptions,
  filterTkpRecalcCurrentRecords,
  isRecordFrozen,
  isLeadStageArtifactEntity,
  useHostLeadClosed,
  isPaymentRegistryEntity,
  isPaymentRegistryPaidRecord,
  useDetailsPostpayDate,
} from "@/features/hardcode";
import {
  EntityBrowseFilterPrefsMenu,
  useEntityBrowseFilterPrefs,
} from "@/features/entity-browse-filter-prefs";
import { cn } from "@/shared/lib/cn";
import {
  ENTITY_TABLE_ACTIONS_WIDTH,
  getEntityTableHeaderMinWidth,
} from "../lib/table-column-width";
import { resolveEntityTableColumnLayout } from "../lib/resolve-table-column-layout";
import {
  clampEntityTableColumnPercent,
  ENTITY_TABLE_RESIZE_MIN_WIDTH_PX,
  getEntityTableDataAreaWidthPx,
  measureEntityTableColumnPercents,
  minEntityTableColumnPercent,
} from "../lib/entity-table-column-resize";
import {
  EntityTableColumnPrefsMenu,
  filterVisibleEntityTableColumns,
  getDefaultHiddenEntityTableColumnIds,
  getLinkedEntityTableColumnOptions,
  useEntityTableColumnPrefs,
} from "@/features/entity-table-column-prefs";
import {
  applyHiddenBrowseFilterFields,
  EntityBrowseFilters,
  entityTabBrowseFilterStorageKeys,
  getEntityBrowseFilterFields,
  recordMatchesFilters,
  recordMatchesSearch,
  usePersistedEntityBrowseFilters,
} from "./EntityBrowseFilters";
import { EntityTableColumnResizeHandle } from "./EntityTableColumnResizeHandle";
import { DeptCalculationsView } from "./DeptCalculationsView";
import { EntityRecordDialog } from "./EntityRecordDialog";
import {
  ServerPageError,
  ServerPageLimitPlate,
  ServerPageSkeleton,
} from "./ServerPageLimitPlate";
import { useEntityTabLinkedRecords } from "./use-entity-tab-linked-records";
import {
  findPaymentRegistryStatusField,
  isPaymentRegistryPaidStatusOption,
} from "@/features/hardcode/payment-requests/model/registry-board";

const dataTableHeadClass =
  "h-9 min-w-0 overflow-hidden border-b border-border bg-foreground/[0.045] px-3 text-[11px] font-semibold tracking-wide whitespace-nowrap text-foreground/65 uppercase";

const dataTableActionsHeadClass =
  "h-9 w-24 min-w-24 max-w-24 border-b border-border bg-foreground/[0.045] px-2 text-right text-[11px] font-semibold tracking-wide text-foreground/65 uppercase";

const dataTableFootClass =
  "h-9 min-w-0 overflow-hidden px-3 py-0 text-foreground/90";

const dataTableActionsFootClass =
  "h-9 w-24 min-w-24 max-w-24 overflow-hidden px-2 py-0";

type RecordEntityTabPanelProps = {
  tab: EntityTab;
  linkedEntity: Entity;
  parentEntityId: string;
  parentRecordId: string;
  entities: Entity[];
  onOpenRelation?: (entityId: string, recordId: string) => void;
  /** Task / preview: same layout, no add / edit / delete. */
  readOnly?: boolean;
  /**
   * Task «Просмотреть вкладки»: show linked rows even when role scope
   * (own / department / filter) would hide them outside the task.
   * Same idea as related-ask `revealDespiteScope`.
   */
  revealDespiteScope?: boolean;
  /** Empty list copy. Writable tasks explain that create stays in the task. */
  emptyHint?: string;
  /**
   * Extra linked ids (e.g. ДДС fact for a stage from the payment calendar).
   * Unioned with ids collected via the parent link field.
   */
  extraRecordIds?: readonly string[];
  /** Merged into create presets (after the parent-link id). */
  createPresetValues?: Record<string, string>;
  /** Prefill «Плановое поступление» when creating a ДДС row from this tab. */
  createPresetPlanLinks?: PlanLinkItem[];
};

type AddFlow = "closed" | "choice" | "existing";

/** One read of the «Выбрать существующие» list — the server caps a page here. */
const LINK_EXISTING_PAGE_LIMIT = 100;
/** The pause before the list is read for a typed search. */
const LINK_EXISTING_SEARCH_DEBOUNCE_MS = 250;

/**
 * Candidates «Выбрать существующие» must satisfy. A paid registry row is not
 * offered: it leaves the registry once paid, as in the tab's own list.
 */
function linkExistingConditions(linkedEntity: Entity): ErRelationFilter | null {
  if (!isPaymentRegistryEntity(linkedEntity)) return null;
  const statusField = findPaymentRegistryStatusField(linkedEntity);
  if (!statusField) return null;
  const paidOptionIds = statusField.listOptions
    .filter((option) => isPaymentRegistryPaidStatusOption(option))
    .map((option) => option.id);
  if (paidOptionIds.length === 0) return null;
  return {
    matches: [],
    conditions: [
      {
        id: "link-existing-not-paid",
        fieldId: statusField.id,
        operator: "notIn",
        values: paidOptionIds,
      },
    ],
  };
}

/** Stable identity for the loading fallback so downstream memos don't churn. */
const EMPTY_HIERARCHY_GROUP_IDS: string[] = [];
const EMPTY_LINKED_RECORDS: EntityRecord[] = [];

function getRecordCardFields(entity: Entity, parentLinkFieldId: string | null) {
  return entity.fields.filter(
    (field) =>
      !isEntityNameField(field) &&
      !isEntityParentLinkField(field, parentLinkFieldId) &&
      isEntityFieldVisibleOnRecord(field),
  );
}

/**
 * Nested-row fields: child entity table columns (`showInTable`), excluding
 * the title (already in the first cell), the parent-link relation, and
 * fields hidden by `visibilityConditions`.
 */
function getNestedRowDisplayFields(
  nestedEntity: Entity,
  parentLinkFieldId: string | null,
  valueContext: EntityValueContext,
  record: EntityRecord,
  role: Role | null = null,
) {
  return getEntityTableFields(nestedEntity.fields, {
    preferArrayOrder: isEntityInternal(nestedEntity),
  }).filter(
    (field) =>
      !isEntityNameField(field) &&
      !isEntityParentLinkField(field, parentLinkFieldId) &&
      canField(role, nestedEntity.id, field.id, "view") &&
      isEntityFieldVisibleByConditions(
        valueContext,
        nestedEntity,
        record,
        field,
      ),
  );
}

function NestedRecordFieldValue({
  entity,
  record,
  field,
  entities,
  valueContext,
}: {
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
  entities: Entity[];
  valueContext: EntityValueContext;
}) {
  const display = formatRecordFieldValue(valueContext, entity, record, field);
  if (field.type === "list") {
    const presentation = resolveEntityListFieldPresentation(field, entities);
    return (
      <ListValueDisplay
        options={excludePaymentRegistryPaidStatusOptions(
          entity,
          field,
          resolveEntityListFieldOptions(field, entities),
        )}
        value={record.values[field.id]}
        multiple={presentation.listMultiple}
        showColors={presentation.listUseColors}
      />
    );
  }
  if (isRecordValueDecorated(field, entity)) {
    return (
      <RecordValue
        ctx={valueContext}
        entity={entity}
        record={record}
        field={field}
      />
    );
  }
  return (
    <span
      className={cn(
        "block truncate",
        display === "—" && "text-muted-foreground/60",
      )}
    >
      {display}
    </span>
  );
}

function NestedRecordFieldsStrip({
  entity,
  record,
  fields,
  entities,
  valueContext,
}: {
  entity: Entity;
  record: EntityRecord;
  fields: EntityField[];
  entities: Entity[];
  valueContext: EntityValueContext;
}) {
  if (fields.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      {fields.map((field) => {
        const display = formatRecordFieldValue(
          valueContext,
          entity,
          record,
          field,
        );
        return (
          <div
            key={field.id}
            className="min-w-0 max-w-[14rem] text-sm text-foreground/90"
            title={
              display === "—"
                ? getEntityFieldDisplayName(field)
                : `${getEntityFieldDisplayName(field)}: ${display}`
            }
          >
            <NestedRecordFieldValue
              entity={entity}
              record={record}
              field={field}
              entities={entities}
              valueContext={valueContext}
            />
          </div>
        );
      })}
    </div>
  );
}

function RecordsTableFieldCell({
  entity,
  record,
  column,
  entities,
  valueContext,
  indent = false,
  indentLevel = 1,
  isGroupStart = false,
  isGroupEnd = false,
  leading = null,
  trailing = null,
  emphasize = false,
  onOpenRecord,
  linkRecord = false,
}: {
  entity: Entity;
  record: EntityRecord;
  column: EntityTableDisplayColumn;
  entities: Entity[];
  valueContext: EntityValueContext;
  indent?: boolean;
  /** Nesting depth for tree guides (1 = under root, 2+ = deeper). */
  indentLevel?: number;
  isGroupStart?: boolean;
  isGroupEnd?: boolean;
  /** Content before the value (e.g. hierarchy expand control). */
  leading?: ReactNode;
  /** Content after the value (e.g. overdue chip). */
  trailing?: ReactNode;
  emphasize?: boolean;
  onOpenRecord?: (record: EntityRecord) => void;
  /** First column: real href for middle-click / open in new tab. */
  linkRecord?: boolean;
}) {
  const guideLevel = Math.max(1, indentLevel);
  const guideLeftPx = 11 + (guideLevel - 1) * 24;
  const contentPadPx = 20 + (guideLevel - 1) * 24;
  const field =
    resolveEntityTableDisplayColumnField(
      valueContext,
      entity,
      record,
      column,
    ) ?? column.fields[0];
  if (!field) {
    return (
      <TableCell className="relative min-w-0 overflow-hidden px-3 py-2 text-muted-foreground/70">
        —
      </TableCell>
    );
  }
  const display = formatRecordFieldValue(valueContext, entity, record, field);
  const listPresentation =
    field.type === "list"
      ? resolveEntityListFieldPresentation(field, entities)
      : null;

  const rawValue = (
    <>
      {field.type === "list" && listPresentation ? (
        <ListValueDisplay
          options={excludePaymentRegistryPaidStatusOptions(
            entity,
            field,
            resolveEntityListFieldOptions(field, entities),
          )}
          value={record.values[field.id]}
          multiple={listPresentation.listMultiple}
          showColors={listPresentation.listUseColors}
        />
      ) : isRecordValueDecorated(field, entity) ? (
        <RecordValue
          ctx={valueContext}
          entity={entity}
          record={record}
          field={field}
        />
      ) : (
        <span
          className={cn(
            "block truncate",
            display === "—" && "text-muted-foreground/70",
          )}
        >
          {display}
        </span>
      )}
    </>
  );
  const value =
    linkRecord && onOpenRecord ? (
      <RecordLink
        entityId={entity.id}
        recordId={record.id}
        onNavigate={() => onOpenRecord(record)}
        onClick={(event) => event.stopPropagation()}
        className="block min-w-0"
      >
        {rawValue}
      </RecordLink>
    ) : (
      rawValue
    );

  return (
    <TableCell
      className={cn(
        "relative min-w-0 overflow-hidden px-3 py-2 text-foreground/90",
        (indent || leading) && "pl-3.5",
        emphasize && "font-medium text-foreground",
      )}
      title={display === "—" ? undefined : display}
    >
      {indent ? (
        <TreeBranchGuides
          isFirst={isGroupStart}
          isLast={isGroupEnd}
          leftPx={guideLeftPx}
          armClassName="w-3"
          elbowTopPx={18}
        />
      ) : null}
      {leading || trailing ? (
        <div
          className="flex min-w-0 items-center gap-1.5"
          style={indent ? { paddingLeft: contentPadPx } : undefined}
        >
          {leading}
          <div className="min-w-0 flex-1">{value}</div>
          {trailing}
        </div>
      ) : (
        <div
          className={cn(indent && "relative")}
          style={indent ? { paddingLeft: contentPadPx } : undefined}
        >
          {value}
        </div>
      )}
    </TableCell>
  );
}

function RecordsTable({
  entity,
  records,
  valueContext,
  parentLinkFieldId,
  flat = false,
  hiddenColumnIds,
  columnResizeMode = false,
  onEdit,
  onDelete,
  canMutateRecord,
  onOpenRecord,
  onOpenNested,
  onCreateNestedChild,
  onCreateInHierarchy,
}: {
  entity: Entity;
  records: EntityRecord[];
  /** The list's own context: its rows, cells and labels. */
  valueContext: EntityValueContext;
  parentLinkFieldId: string | null;
  /** Ignore entity table hierarchy — flat rows for this tab only. */
  flat?: boolean;
  /** Personal column visibility prefs (same store as the entity browse table). */
  hiddenColumnIds?: ReadonlySet<string>;
  /** Excel-like column resize (persists to entity field widths). */
  columnResizeMode?: boolean;
  onEdit?: (record: EntityRecord) => void;
  onDelete?: (record: EntityRecord) => void;
  /** Per-record edit/delete (e.g. «Задачи»: only постановщик). */
  canMutateRecord?: (record: EntityRecord) => boolean;
  /** Row click — open full record page. */
  onOpenRecord?: (record: EntityRecord) => void;
  onOpenNested?: (entityId: string, recordId: string) => void;
  /** Create a nested-entity record under this host row (nested hierarchy). */
  onCreateNestedChild?: (parentRecordId: string) => void;
  /** Create a record under a hierarchy group / subgroup (field grouping). */
  onCreateInHierarchy?: (groupValue: string, subgroupValue?: string) => void;
}) {
  const canMutate = onEdit != null || onDelete != null;
  const { entities } = useEntityConfig();
  // Nested rows are another entity's records, read from the store as before.
  const nestedValueContext = useDisplayValueContext(entity);
  const role = useCurrentRole();
  const trackerOverdueList = isTaskOverdueSubjectEntity(entity);
  const [draftColumnPercents, setDraftColumnPercents] = useState<
    number[] | null
  >(null);
  const [resizingColumnIndex, setResizingColumnIndex] = useState<number | null>(
    null,
  );
  const tableRef = useRef<HTMLTableElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [dataAreaWidthPx, setDataAreaWidthPx] = useState(0);
  const nestedTarget = flat
    ? null
    : resolveEntityTableNestedTarget(entity, entities);
  const parentField =
    flat || nestedTarget ? null : resolveEntityTableParentField(entity);
  const subgroupField =
    flat || nestedTarget ? null : resolveEntityTableSubgroupField(entity);
  const isSelfHierarchy = Boolean(
    parentField &&
    !subgroupField &&
    isEntityTableSelfHierarchyField(parentField, entity.id),
  );
  /** `null` — all groups expanded by default until the user toggles. */
  const [expandedIds, setExpandedIds] = useState<Set<string> | null>(null);

  const visibleNestedValue = useAsyncValue(async () => {
    if (!nestedTarget) return null;
    return readVisibleEntityRecords(nestedTarget.entity);
  }, [nestedTarget]);
  const visibleNested =
    visibleNestedValue.status === "ready" ? visibleNestedValue.value : null;

  const hierarchyGroupIdsValue = useAsyncValue(async () => {
    if (nestedTarget) {
      if (!visibleNested) return [] as string[];
      return (
        await flattenEntityTableNestedRows(
          records,
          nestedTarget,
          new Set(),
          (record) => getEntityRecordTitle(valueContext, entity, record),
          visibleNested,
        )
      )
        .filter((row) => row.kind === "group")
        .map((row) => row.id);
    }
    if (!parentField) return [] as string[];
    if (isSelfHierarchy) {
      const fullyExpanded = new Set(records.map((record) => record.id));
      return flattenEntityTableHierarchyRows(
        records,
        parentField,
        fullyExpanded,
        entities,
        subgroupField,
        entity.id,
      ).flatMap((row) =>
        row.kind === "record" && (row.childCount ?? 0) > 0
          ? [row.record.id]
          : [],
      );
    }
    // Fully expand roots so subgroup row ids are included.
    const rootIds = flattenEntityTableHierarchyRows(
      records,
      parentField,
      new Set(),
      entities,
      subgroupField,
      entity.id,
    ).flatMap((row) =>
      row.kind === "group" && row.depth === 0 ? [row.id] : [],
    );
    return flattenEntityTableHierarchyRows(
      records,
      parentField,
      new Set(rootIds),
      entities,
      subgroupField,
      entity.id,
    ).flatMap((row) => (row.kind === "group" ? [row.id] : []));
  }, [
    entities,
    entity,
    isSelfHierarchy,
    nestedTarget,
    parentField,
    records,
    subgroupField,
    valueContext,
    visibleNested,
  ]);
  const hierarchyGroupIds =
    hierarchyGroupIdsValue.status === "ready"
      ? hierarchyGroupIdsValue.value
      : EMPTY_HIERARCHY_GROUP_IDS;

  const effectiveExpandedIds = useMemo(
    () => expandedIds ?? new Set(hierarchyGroupIds),
    [expandedIds, hierarchyGroupIds],
  );

  const hierarchyRowsValue = useAsyncValue(async () => {
    if (nestedTarget) {
      if (!visibleNested) return [];
      return await flattenEntityTableNestedRows(
        records,
        nestedTarget,
        effectiveExpandedIds,
        (record) => getEntityRecordTitle(valueContext, entity, record),
        visibleNested,
      );
    }
    if (!parentField) return null;
    return flattenEntityTableHierarchyRows(
      records,
      parentField,
      effectiveExpandedIds,
      entities,
      subgroupField,
      entity.id,
    );
  }, [
    effectiveExpandedIds,
    entities,
    entity,
    nestedTarget,
    parentField,
    records,
    subgroupField,
    valueContext,
    visibleNested,
  ]);
  const hierarchyRowsRaw =
    hierarchyRowsValue.status === "ready" ? hierarchyRowsValue.value : null;
  const hierarchyRows = useMemo(() => {
    if (
      !hierarchyRowsRaw ||
      nestedTarget ||
      !parentField ||
      isSelfHierarchy ||
      !trackerOverdueList
    ) {
      return hierarchyRowsRaw;
    }
    if (hierarchyRowsRaw.some((row) => row.kind === "nested")) {
      return hierarchyRowsRaw;
    }
    return orderEntityTableHierarchyRowsByRecordIds(
      hierarchyRowsRaw as EntityTableHierarchyRow[],
      records,
      parentField,
    );
  }, [
    hierarchyRowsRaw,
    isSelfHierarchy,
    nestedTarget,
    parentField,
    records,
    trackerOverdueList,
  ]);

  /** Child counts for nested groups (even when collapsed). */
  const nestedChildCountByParentIdValue = useAsyncValue(async () => {
    if (!nestedTarget || !visibleNested) return null;
    const map = new Map<string, number>();
    for (const parent of records) {
      const count = visibleNested.filter((record) =>
        entityRelationIncludesId(
          record.values[nestedTarget.parentLinkFieldId],
          parent.id,
        ),
      ).length;
      map.set(parent.id, count);
    }
    return map;
  }, [nestedTarget, records, visibleNested]);
  const nestedChildCountByParentId =
    nestedChildCountByParentIdValue.status === "ready"
      ? nestedChildCountByParentIdValue.value
      : null;

  const columns = useMemo(() => {
    const hideFieldIds = parentField
      ? new Set(
          [parentField.id, subgroupField?.id].filter((id): id is string =>
            Boolean(id),
          ),
        )
      : null;
    const allColumns = getLinkedEntityTableColumnOptions(entity, role, {
      parentLinkFieldId,
      hideFieldIds,
    });
    if (!hiddenColumnIds || hiddenColumnIds.size === 0) return allColumns;
    return filterVisibleEntityTableColumns(allColumns, hiddenColumnIds);
  }, [
    entity,
    hiddenColumnIds,
    parentField,
    parentLinkFieldId,
    role,
    subgroupField,
  ]);
  const columnMinWidths = columns.map((column, index) => {
    const primary = column.fields[0];
    const listLabels =
      column.fields.length === 1 && primary?.type === "list"
        ? excludePaymentRegistryPaidStatusOptions(
            entity,
            primary,
            resolveEntityListFieldOptions(primary, entities),
          ).map((option) => option.name)
        : undefined;
    return getEntityTableHeaderMinWidth(column.label, {
      first: index === 0,
      numberLike: isEntityTableDisplayColumnNumeric(column),
      listLabels,
      sortable: false,
    });
  });
  const fixedColsWidth = canMutate ? ENTITY_TABLE_ACTIONS_WIDTH : 0;

  const columnResizeScopeKey = `${entity.id}:${columns.length}:${columnResizeMode ? 1 : 0}`;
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

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      setDataAreaWidthPx(Math.max(1, width - fixedColsWidth));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fixedColsWidth, columns.length, columnResizeMode]);

  const percentLayout = resolveEntityTableColumnLayout(
    columns.map((column, index) => ({
      tableWidthPercent:
        draftColumnPercents?.[index] ??
        column.fields[0]?.tableWidthPercent ??
        null,
      minWidthPx: columnMinWidths[index] ?? 72,
    })),
    fixedColsWidth,
    dataAreaWidthPx,
  );
  const tableMinWidth =
    columnMinWidths.reduce((sum, width) => sum + width, 0) + fixedColsWidth;
  const tableWidthStyle = percentLayout.usesPercentLayout
    ? percentLayout.tableWidthStyle
    : {
        width: `max(100%, ${tableMinWidth}px)`,
        minWidth: tableMinWidth,
      };

  function persistColumnPercents(percents: number[]) {
    const widths = columns.flatMap((column, index) => {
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
    if (headerCells.length !== columns.length) return;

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
  const totalColumns = columns.filter((column) =>
    entityTableDisplayColumnIncludeInTotal(column),
  );
  const showTotalsRow =
    !nestedTarget && totalColumns.length > 0 && records.length > 0;
  const columnTotals = showTotalsRow
    ? Object.fromEntries(
        totalColumns.map((column) => [
          column.id,
          records.reduce(
            (sum, record) =>
              sum +
              (getEntityTableDisplayColumnNumber(
                valueContext,
                entity,
                record,
                column,
              ) ?? 0),
            0,
          ),
        ]),
      )
    : {};

  const bodyRows =
    hierarchyRows ??
    records.map((record) => ({
      kind: "record" as const,
      record,
      groupId: "",
      rootGroupId: "",
      depth: 1 as const,
    }));

  const recordMeta = useMemo(() => {
    if (!hierarchyRows) return null;
    const meta = new Map<
      string,
      {
        isGroupStart: boolean;
        isGroupEnd: boolean;
        depth: number;
        childCount: number;
        expanded: boolean;
      }
    >();
    for (let i = 0; i < hierarchyRows.length; i += 1) {
      const row = hierarchyRows[i];
      if (!row || (row.kind !== "record" && row.kind !== "nested")) continue;
      let isGroupStart = true;
      let isGroupEnd = true;
      if (isSelfHierarchy && row.kind === "record" && row.depth > 0) {
        for (let j = i - 1; j >= 0; j -= 1) {
          const prev = hierarchyRows[j]!;
          if (prev.kind !== "record") break;
          if (prev.depth < row.depth) break;
          if (prev.depth === row.depth && prev.groupId === row.groupId) {
            isGroupStart = false;
            break;
          }
        }
        for (let j = i + 1; j < hierarchyRows.length; j += 1) {
          const next = hierarchyRows[j]!;
          if (next.kind !== "record") break;
          if (next.depth < row.depth) break;
          if (next.depth === row.depth && next.groupId === row.groupId) {
            isGroupEnd = false;
            break;
          }
        }
      } else {
        const prev = hierarchyRows[i - 1];
        const next = hierarchyRows[i + 1];
        const prevSame =
          prev?.kind === "record" || prev?.kind === "nested"
            ? prev.groupId === row.groupId
            : false;
        const nextSame =
          next?.kind === "record" || next?.kind === "nested"
            ? next.groupId === row.groupId
            : false;
        isGroupStart = !prevSame;
        isGroupEnd = !nextSame;
      }
      const childCount = row.kind === "record" ? (row.childCount ?? 0) : 0;
      meta.set(`${row.groupId}:${row.record.id}`, {
        isGroupStart,
        isGroupEnd,
        depth: "depth" in row ? row.depth : 1,
        childCount,
        expanded:
          isSelfHierarchy && childCount > 0
            ? effectiveExpandedIds.has(row.record.id)
            : false,
      });
    }
    return meta;
  }, [effectiveExpandedIds, hierarchyRows, isSelfHierarchy]);

  return (
    <div className="flex min-h-0 flex-col gap-2">
      {columnResizeMode ? (
        <p className="shrink-0 px-1 text-xs text-muted-foreground">
          Тяните правый край заголовка колонки. Остальные колонки сохраняют
          ширину; если сумма больше экрана — появится горизонтальный скролл.
        </p>
      ) : null}
      <div ref={tableScrollRef} className="min-w-0 overflow-x-auto">
        <Table
          ref={tableRef}
          className="table-fixed w-auto max-w-none text-[13px]"
          containerClassName="overflow-visible"
          style={tableWidthStyle}
        >
          <colgroup>
            {columns.map((column, index) => (
              <col
                key={column.id}
                style={
                  percentLayout.usesPercentLayout
                    ? percentLayout.colStyles[index]
                    : {
                        width: columnMinWidths[index],
                        minWidth: columnMinWidths[index],
                      }
                }
              />
            ))}
            {canMutate ? (
              <col
                style={{
                  width: ENTITY_TABLE_ACTIONS_WIDTH,
                  minWidth: ENTITY_TABLE_ACTIONS_WIDTH,
                }}
              />
            ) : null}
          </colgroup>
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              {columns.map((column, index) => (
                <TableHead
                  key={column.id}
                  data-entity-table-col={column.id}
                  data-resizing={
                    resizingColumnIndex === index ? "true" : undefined
                  }
                  title={column.label}
                  className={cn(
                    dataTableHeadClass,
                    "group/col relative overflow-visible",
                    index === 0 && "pl-3.5",
                    columnResizeMode && "select-none pr-3.5",
                    resizingColumnIndex === index && "z-20 bg-muted/70",
                  )}
                  style={
                    percentLayout.usesPercentLayout
                      ? percentLayout.colStyles[index]
                      : {
                          width: columnMinWidths[index],
                          minWidth: columnMinWidths[index],
                        }
                  }
                >
                  <span className="block truncate">{column.label}</span>
                  <EntityTableColumnResizeHandle
                    active={columnResizeMode}
                    resizing={resizingColumnIndex === index}
                    onResizeStart={(event) => startColumnResize(index, event)}
                  />
                </TableHead>
              ))}
              {canMutate ? (
                <TableHead className={dataTableActionsHeadClass}>
                  Действия
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody className="[&_tr:last-child]:border-0">
            {bodyRows.map((row) => {
              if (row.kind === "group") {
                const groupId = row.id;
                const expanded = effectiveExpandedIds.has(groupId);
                const parentRecord =
                  "parentRecord" in row ? row.parentRecord : null;
                const nestedCount =
                  nestedChildCountByParentId?.get(groupId) ?? row.childCount;

                function toggleExpanded(event: {
                  stopPropagation: () => void;
                }) {
                  event.stopPropagation();
                  setExpandedIds((prev) => {
                    const next = new Set(prev ?? effectiveExpandedIds);
                    if (expanded) next.delete(groupId);
                    else next.add(groupId);
                    return next;
                  });
                }

                const expandButton = (
                  <button
                    type="button"
                    className={cn(
                      "relative z-[1] inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                      expanded && "bg-muted text-foreground",
                    )}
                    aria-label={expanded ? "Свернуть" : "Развернуть"}
                    aria-expanded={expanded}
                    onClick={toggleExpanded}
                  >
                    {expanded ? (
                      <ChevronDown className="size-3.5" />
                    ) : (
                      <ChevronRight className="size-3.5" />
                    )}
                  </button>
                );

                // Nested hierarchy: parent is a normal record row; children follow as list rows.
                if (parentRecord && nestedTarget) {
                  const nestedLabel = nestedTarget.label.trim() || "Связанные";
                  const showEmptyAdd = expanded && nestedCount === 0;
                  const parentOverdue =
                    trackerOverdueList &&
                    isTaskRecordOverdue(entity, parentRecord, {
                      entities: valueContext.entities,
                      today: valueContext.today,
                    });
                  const parentHasOverdueSubtask =
                    trackerOverdueList &&
                    !parentOverdue &&
                    isTaskOverdueSubjectEntity(nestedTarget.entity) &&
                    (visibleNested ?? []).some(
                      (child) =>
                        parseEntityRelationIds(
                          child.values[nestedTarget.parentLinkFieldId],
                        ).includes(parentRecord.id) &&
                        isTaskRecordOverdue(nestedTarget.entity, child, {
                          entities: nestedValueContext.entities,
                          today: nestedValueContext.today,
                        }),
                    );
                  return (
                    <Fragment key={`group:${groupId}`}>
                      <TableRow
                        className={cn(
                          "border-border/70 hover:bg-muted/35",
                          parentOverdue && "bg-destructive/[0.04]",
                          onOpenRecord && "cursor-pointer",
                          expanded && "border-b-transparent",
                        )}
                        onClick={
                          onOpenRecord
                            ? () => onOpenRecord(parentRecord)
                            : undefined
                        }
                      >
                        {columns.map((column, index) => (
                          <RecordsTableFieldCell
                            key={column.id}
                            entity={entity}
                            record={parentRecord}
                            column={column}
                            entities={entities}
                            valueContext={valueContext}
                            emphasize={index === 0}
                            onOpenRecord={onOpenRecord}
                            linkRecord={index === 0 && Boolean(onOpenRecord)}
                            leading={
                              index === 0 ? (
                                <span className="inline-flex items-center gap-1.5">
                                  {expandButton}
                                  {!expanded && nestedCount > 0 ? (
                                    <span
                                      className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground"
                                      title={`${nestedLabel}: ${nestedCount}`}
                                    >
                                      {nestedCount}
                                    </span>
                                  ) : null}
                                </span>
                              ) : null
                            }
                            trailing={
                              index === 0 && parentHasOverdueSubtask ? (
                                <TaskOverdueChip kind="hasOverdueSubtask" />
                              ) : null
                            }
                          />
                        ))}
                        {canMutate ? (
                          <TableCell className="w-24 min-w-24 max-w-24 px-2 py-1.5 text-right">
                            <div
                              className="inline-flex items-center justify-end gap-0.5"
                              onClick={(event) => event.stopPropagation()}
                            >
                              {onEdit &&
                              (canMutateRecord?.(parentRecord) ?? true) ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  className="size-7 text-foreground"
                                  aria-label="Редактировать запись"
                                  onClick={() => onEdit(parentRecord)}
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                              ) : null}
                              {onDelete &&
                              (canMutateRecord?.(parentRecord) ?? true) ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  className="size-7 text-foreground hover:text-destructive"
                                  aria-label="Удалить запись"
                                  onClick={() => onDelete(parentRecord)}
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              ) : null}
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                      {showEmptyAdd && onCreateNestedChild ? (
                        <TableRow className="border-border/70 hover:bg-transparent">
                          <TableCell
                            colSpan={columns.length + (canMutate ? 1 : 0)}
                            className="relative px-3 py-1.5 pl-3.5"
                          >
                            <TreeBranchGuides
                              isFirst
                              isLast
                              className="left-[23px]"
                              armClassName="w-3"
                              elbowTopPx={18}
                            />
                            <button
                              type="button"
                              className="relative ml-8 flex h-8 w-full max-w-md items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                              onClick={() => onCreateNestedChild(groupId)}
                            >
                              <Plus className="size-3.5 shrink-0" />
                              Добавить в «{nestedLabel}»
                            </button>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                }

                // List-field hierarchy: option label only (root or subgroup).
                const isSubgroup = row.depth === 1;
                const rootGroupId = isSubgroup
                  ? (row.parentGroupId ?? "")
                  : row.id;
                return (
                  <TableRow
                    key={`group:${groupId}`}
                    className={cn(
                      "border-border/70",
                      isSubgroup ? "bg-background" : "bg-muted/70",
                      expanded ? "border-b-transparent" : "border-b-border/70",
                    )}
                  >
                    <TableCell
                      colSpan={Math.max(columns.length, 1)}
                      className={cn(
                        "relative min-w-0 px-3 py-2",
                        isSubgroup
                          ? "py-1.5 font-medium text-muted-foreground"
                          : "font-semibold text-foreground",
                      )}
                    >
                      {isSubgroup ? (
                        <TreeBranchGuides
                          isFirst={false}
                          isLast={!expanded}
                          className="left-[11px]"
                          armClassName="w-3"
                          elbowTopPx={18}
                        />
                      ) : null}
                      <div
                        className={cn(
                          "flex min-w-0 items-center gap-1.5",
                          isSubgroup && "relative pl-5",
                        )}
                      >
                        {expandButton}
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate",
                            isSubgroup ? "text-[12.5px]" : "text-sm",
                          )}
                        >
                          {row.label}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="w-24 min-w-24 max-w-24 px-2 py-1.5 text-right">
                      <div
                        className="inline-flex items-center justify-end gap-0.5"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <span
                          className={cn(
                            "px-0.5 text-[11px] font-medium tabular-nums",
                            isSubgroup
                              ? "text-muted-foreground/80"
                              : "text-muted-foreground",
                          )}
                        >
                          {row.childCount}
                        </span>
                        {onCreateInHierarchy && parentField ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className={cn(
                              "text-foreground",
                              isSubgroup ? "size-6" : "size-7",
                            )}
                            aria-label="Добавить запись в группу"
                            title="Добавить запись в группу"
                            onClick={() => {
                              setExpandedIds((prev) => {
                                const next = new Set(
                                  prev ?? effectiveExpandedIds,
                                );
                                next.add(groupId);
                                if (rootGroupId) next.add(rootGroupId);
                                return next;
                              });
                              onCreateInHierarchy(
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
                  </TableRow>
                );
              }

              if (row.kind === "nested") {
                const nestedEntity = nestedTarget!.entity;
                const meta = recordMeta?.get(`${row.groupId}:${row.record.id}`);
                const title = getEntityRecordTitle(
                  nestedValueContext,
                  nestedEntity,
                  row.record,
                );
                const nestedFields = getNestedRowDisplayFields(
                  nestedEntity,
                  nestedTarget!.parentLinkFieldId,
                  nestedValueContext,
                  row.record,
                  role,
                );
                const isLastChild = meta?.isGroupEnd === true;
                const showAddAfter =
                  isLastChild && Boolean(onCreateNestedChild) && nestedTarget;
                const restColSpan = Math.max(columns.length - 1, 0);
                const nestedOverdue = isTaskRecordOverdue(
                  nestedEntity,
                  row.record,
                  {
                    entities: nestedValueContext.entities,
                    today: nestedValueContext.today,
                  },
                );

                return (
                  <Fragment key={`nested:${row.record.id}`}>
                    <TableRow
                      className={cn(
                        "group/nested cursor-pointer border-border/70 hover:bg-muted/40",
                        nestedOverdue && "bg-destructive/[0.04]",
                        isLastChild && !showAddAfter
                          ? "border-b-border/70"
                          : "border-b-transparent",
                      )}
                      onClick={() =>
                        onOpenNested?.(nestedTarget!.entityId, row.record.id)
                      }
                    >
                      <TableCell className="relative min-w-0 overflow-hidden px-3 py-2 pl-3.5">
                        <TreeBranchGuides
                          isFirst={meta?.isGroupStart}
                          isLast={isLastChild && !showAddAfter}
                          className="left-[23px]"
                          armClassName="w-3"
                          elbowTopPx={18}
                        />
                        <div className="relative ml-8 min-w-0 py-0.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="block min-w-0 truncate text-sm font-medium text-foreground"
                              title={title}
                            >
                              {title}
                            </span>
                          </div>
                          {nestedFields.length > 0 && restColSpan === 0 ? (
                            <div className="mt-1.5">
                              <NestedRecordFieldsStrip
                                entity={nestedEntity}
                                record={row.record}
                                fields={nestedFields}
                                entities={entities}
                                valueContext={nestedValueContext}
                              />
                            </div>
                          ) : null}
                        </div>
                      </TableCell>
                      {restColSpan > 0 ? (
                        <TableCell
                          colSpan={restColSpan}
                          className="min-w-0 overflow-hidden px-3 py-2 align-middle"
                        >
                          <NestedRecordFieldsStrip
                            entity={nestedEntity}
                            record={row.record}
                            fields={nestedFields}
                            entities={entities}
                            valueContext={nestedValueContext}
                          />
                        </TableCell>
                      ) : null}
                      <TableCell className="w-24 min-w-24 max-w-24 px-2 py-2 text-right align-middle">
                        <div
                          className="inline-flex items-center justify-end opacity-0 transition-opacity group-hover/nested:opacity-100"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-muted-foreground hover:text-foreground"
                            aria-label="Открыть"
                            title="Открыть"
                            onClick={() =>
                              onOpenNested?.(
                                nestedTarget!.entityId,
                                row.record.id,
                              )
                            }
                          >
                            <ChevronRight className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {showAddAfter ? (
                      <TableRow className="border-border/70 hover:bg-transparent">
                        <TableCell
                          colSpan={columns.length + (canMutate ? 1 : 0)}
                          className="relative px-3 py-1 pl-3.5"
                        >
                          <TreeBranchGuides
                            isFirst={false}
                            isLast
                            className="left-[23px]"
                            armClassName="w-3"
                            elbowTopPx={16}
                          />
                          <button
                            type="button"
                            className="relative ml-8 flex h-8 w-full max-w-md items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                            onClick={() => onCreateNestedChild?.(row.groupId)}
                          >
                            <Plus className="size-3.5 shrink-0" />
                            Добавить
                          </button>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              }

              const record = row.record;
              const rowKey = `${row.groupId}:${record.id}`;
              const meta = recordMeta?.get(rowKey);
              const recordDepth = meta?.depth ?? row.depth;
              const childCount = meta?.childCount ?? 0;
              const recordExpanded = meta?.expanded === true;
              const indented =
                Boolean(parentField) &&
                (isSelfHierarchy ? recordDepth > 0 : true);
              const indentLevel = isSelfHierarchy
                ? Math.max(1, recordDepth)
                : recordDepth >= 2
                  ? 2
                  : 1;
              const expandLeading =
                isSelfHierarchy && childCount > 0 ? (
                  <button
                    type="button"
                    className={cn(
                      "relative z-[1] inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                      recordExpanded && "bg-muted text-foreground",
                    )}
                    aria-label={recordExpanded ? "Свернуть" : "Развернуть"}
                    aria-expanded={recordExpanded}
                    onClick={(event) => {
                      event.stopPropagation();
                      setExpandedIds((prev) => {
                        const next = new Set(prev ?? effectiveExpandedIds);
                        if (recordExpanded) next.delete(record.id);
                        else next.add(record.id);
                        return next;
                      });
                    }}
                  >
                    {recordExpanded ? (
                      <ChevronDown className="size-3.5" />
                    ) : (
                      <ChevronRight className="size-3.5" />
                    )}
                  </button>
                ) : null;

              const recordOverdue =
                trackerOverdueList &&
                isTaskRecordOverdue(entity, record, {
                  entities: valueContext.entities,
                  today: valueContext.today,
                });
              return (
                <TableRow
                  key={rowKey}
                  className={cn(
                    "border-border/70 hover:bg-muted/35",
                    recordOverdue && "bg-destructive/[0.04]",
                    onOpenRecord && "cursor-pointer",
                  )}
                  onClick={
                    onOpenRecord ? () => onOpenRecord(record) : undefined
                  }
                >
                  {columns.map((column, index) => (
                    <RecordsTableFieldCell
                      key={column.id}
                      entity={entity}
                      record={record}
                      column={column}
                      entities={entities}
                      valueContext={valueContext}
                      indent={indented && index === 0}
                      indentLevel={indentLevel}
                      isGroupStart={meta?.isGroupStart}
                      isGroupEnd={meta?.isGroupEnd}
                      leading={index === 0 ? expandLeading : null}
                      onOpenRecord={onOpenRecord}
                      linkRecord={index === 0 && Boolean(onOpenRecord)}
                    />
                  ))}
                  {canMutate ? (
                    <TableCell className="w-24 min-w-24 max-w-24 px-2 py-1.5 text-right">
                      <div
                        className="inline-flex items-center justify-end gap-0"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {isSelfHierarchy &&
                        onCreateInHierarchy &&
                        parentField ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-foreground"
                            aria-label="Добавить дочернюю запись"
                            title="Добавить дочернюю запись"
                            onClick={() => {
                              setExpandedIds((prev) => {
                                const next = new Set(
                                  prev ?? effectiveExpandedIds,
                                );
                                next.add(record.id);
                                return next;
                              });
                              onCreateInHierarchy(record.id);
                            }}
                          >
                            <Plus className="size-3.5" />
                          </Button>
                        ) : null}
                        {onEdit && (canMutateRecord?.(record) ?? true) ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-foreground"
                            aria-label="Редактировать запись"
                            onClick={() => onEdit(record)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                        ) : null}
                        {onDelete && (canMutateRecord?.(record) ?? true) ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-foreground hover:text-destructive"
                            aria-label="Удалить запись"
                            onClick={() => onDelete(record)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
          {showTotalsRow ? (
            <TableFooter className="sticky bottom-0 z-[5] border-t border-border bg-muted [&>tr]:h-9 [&>tr]:border-0">
              <TableRow className="h-9 hover:bg-transparent">
                {columns.map((column, index) => {
                  const isTotalColumn =
                    entityTableDisplayColumnIncludeInTotal(column);
                  const totalValue = isTotalColumn
                    ? formatEntityDecimalTotal(columnTotals[column.id] ?? 0)
                    : null;

                  return (
                    <TableCell
                      key={column.id}
                      className={cn(
                        dataTableFootClass,
                        index === 0 && "pl-3.5 font-medium text-foreground",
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
                        <span className="block truncate">{totalValue}</span>
                      ) : (
                        <span className="text-muted-foreground/50">—</span>
                      )}
                    </TableCell>
                  );
                })}
                {canMutate ? (
                  <TableCell className={dataTableActionsFootClass} />
                ) : null}
              </TableRow>
            </TableFooter>
          ) : null}
        </Table>
      </div>
    </div>
  );
}

function getRecordTitle(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
) {
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  if (!nameField) return "Без названия";
  const label = formatRecordFieldValue(ctx, entity, record, nameField);
  return label === "—" ? "Без названия" : label;
}

const RECORD_CARD_COLLAPSED_MAX_HEIGHT = 220;
const RECORD_CARD_FIELD_COLUMNS = 4;

function fieldColSpanOf(value: number | string | undefined) {
  const span = typeof value === "string" ? Number(value) : (value ?? 1);
  return Math.min(
    RECORD_CARD_FIELD_COLUMNS,
    Math.max(1, Number.isFinite(span) ? span : 1),
  );
}

function RecordCardFieldValue({
  entity,
  record,
  field,
  entities,
  valueContext,
  onOpenRelation,
}: {
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
  entities: Entity[];
  valueContext: EntityValueContext;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const label = getEntityFieldDisplayName(field);
  const display = formatRecordFieldValue(valueContext, entity, record, field);
  const empty = display === "—";
  const listPresentation =
    field.type === "list"
      ? resolveEntityListFieldPresentation(field, entities)
      : null;
  const openTargets =
    onOpenRelation && !empty
      ? resolveRecordValueOpenTargets(entity, record, field, entities, display)
      : [];

  return (
    <div className="min-w-0">
      <p className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </p>
      {field.type === "list" && listPresentation ? (
        <div className="mt-1">
          <ListValueDisplay
            options={excludePaymentRegistryPaidStatusOptions(
              entity,
              field,
              resolveEntityListFieldOptions(field, entities),
            )}
            value={record.values[field.id]}
            multiple={listPresentation.listMultiple}
            showColors={listPresentation.listUseColors}
          />
        </div>
      ) : openTargets.length === 1 ? (
        <RecordLink
          entityId={openTargets[0]!.entityId}
          recordId={openTargets[0]!.recordId}
          title={openTargets[0]!.label}
          onNavigate={() =>
            onOpenRelation?.(openTargets[0]!.entityId, openTargets[0]!.recordId)
          }
          className="mt-1 block w-full truncate text-left text-sm font-medium text-primary underline-offset-2 hover:underline"
        >
          {openTargets[0]!.label}
        </RecordLink>
      ) : openTargets.length > 1 ? (
        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1">
          {openTargets.map((target) => (
            <RecordLink
              key={target.recordId}
              entityId={target.entityId}
              recordId={target.recordId}
              title={target.label}
              onNavigate={() =>
                onOpenRelation?.(target.entityId, target.recordId)
              }
              className="truncate text-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              {target.label}
            </RecordLink>
          ))}
        </div>
      ) : isRecordValueDecorated(field, entity) ? (
        <RecordValue
          ctx={valueContext}
          entity={entity}
          record={record}
          field={field}
          className="mt-1 font-medium"
        />
      ) : (
        <p
          className={cn(
            "mt-1 text-sm font-medium",
            empty ? "text-muted-foreground/70" : "text-foreground",
            !empty && "truncate",
          )}
          title={empty ? undefined : display}
        >
          {display}
        </p>
      )}
    </div>
  );
}

function RecordCard({
  entity,
  record,
  valueContext,
  parentEntity,
  parentRecord,
  parentLinkFieldId,
  single = false,
  onOpen,
  onOpenRelation,
  onEdit,
  onDelete,
}: {
  entity: Entity;
  record: EntityRecord;
  /** The list's own context: its rows, cells and labels. */
  valueContext: EntityValueContext;
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
  parentLinkFieldId: string | null;
  /** Full layout from field settings; never collapses. */
  single?: boolean;
  onOpen?: () => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const { entities } = useEntityConfig();
  const postpayDate = useDetailsPostpayDate({
    entity,
    record,
    parentEntity,
    parentRecord,
  });
  const fields = getRecordCardFields(entity, parentLinkFieldId).filter(
    (field) =>
      isEntityFieldVisibleByConditions(valueContext, entity, record, field),
  );
  const groups = groupEntityFields(fields, entity.fieldGroups).filter(
    (group) => group.fields.length > 0,
  );
  const flatFields = groups.flatMap((group) => group.fields);
  const title = getRecordTitle(valueContext, entity, record);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    if (single) return;
    const node = bodyRef.current;
    if (!node) return;

    function measure() {
      if (!node) return;
      setOverflows(node.scrollHeight > RECORD_CARD_COLLAPSED_MAX_HEIGHT + 1);
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [flatFields.length, record.id, single]);

  const showToggle = !single && (overflows || expanded);
  const showGroupHeaders =
    single &&
    groups.length > 1 &&
    groups.some(
      (group) =>
        group.name !== PRIMARY_ENTITY_FIELD_GROUP &&
        !isEntityFieldGroupTitleHidden(group.name, entity.fieldGroups),
    );

  return (
    <article
      className={cn(
        "group/card overflow-hidden rounded-xl border border-border bg-card",
        onOpen && "transition-colors hover:border-primary/35",
      )}
    >
      <header className="flex items-center gap-2 border-b border-border/80 px-4 py-3">
        {onOpen ? (
          <button
            type="button"
            className="group/title flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title={`Открыть «${title}»`}
            aria-label={`Открыть запись «${title}»`}
            onClick={onOpen}
          >
            <span className="min-w-0 truncate text-sm font-semibold text-primary underline-offset-2 group-hover/title:underline">
              {title}
            </span>
            <ArrowUpRight
              className="size-3.5 shrink-0 text-primary/70 transition-colors group-hover/title:text-primary"
              aria-hidden
            />
          </button>
        ) : (
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {title}
          </h3>
        )}
        {onOpen || onEdit || onDelete ? (
          <div
            className={cn(
              "flex shrink-0 items-center gap-0.5",
              !single &&
                "opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 focus-within:opacity-100",
            )}
          >
            {onOpen ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8"
                aria-label="Открыть запись"
                title="Открыть"
                onClick={onOpen}
              >
                <ChevronRight className="size-3.5" />
              </Button>
            ) : null}
            {onEdit ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8"
                aria-label="Редактировать"
                onClick={onEdit}
              >
                <Pencil className="size-3.5" />
              </Button>
            ) : null}
            {onDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8 text-muted-foreground hover:text-destructive"
                aria-label="Удалить"
                onClick={onDelete}
              >
                <Trash2 className="size-3.5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>

      {single ? (
        <div className="grid grid-cols-2 items-start gap-4 p-4">
          {groups.map((group) => {
            const span = Math.min(
              ENTITY_FIELD_GROUP_COLUMNS,
              Math.max(1, group.colSpan),
            );
            const showHeader =
              showGroupHeaders &&
              group.name !== PRIMARY_ENTITY_FIELD_GROUP &&
              !isEntityFieldGroupTitleHidden(group.name, entity.fieldGroups);
            return (
              <div
                key={group.name}
                className={cn(
                  "min-w-0",
                  showHeader &&
                    "overflow-hidden rounded-lg border border-border/70",
                )}
                style={{ gridColumn: `span ${span}` }}
              >
                {showHeader ? (
                  <header className="flex h-8 items-center border-b border-border/70 bg-muted/30 px-3">
                    <h4 className="min-w-0 truncate text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                      {group.name}
                    </h4>
                  </header>
                ) : null}
                <div
                  className={cn(
                    "grid gap-x-6 gap-y-4",
                    showHeader ? "p-3" : null,
                  )}
                  style={{
                    gridTemplateColumns: `repeat(${RECORD_CARD_FIELD_COLUMNS}, minmax(0, 1fr))`,
                  }}
                >
                  {group.fields.map((field) => (
                    <div
                      key={field.id}
                      className="min-w-0"
                      style={{
                        gridColumn: `span ${fieldColSpanOf(field.colSpan)}`,
                      }}
                    >
                      <RecordCardFieldValue
                        entity={entity}
                        record={record}
                        field={field}
                        entities={entities}
                        valueContext={valueContext}
                        onOpenRelation={onOpenRelation}
                      />
                    </div>
                  ))}
                  {postpayDate && group.name === postpayDate.groupName ? (
                    <div
                      className="min-w-0"
                      style={{
                        gridColumn: `span ${fieldColSpanOf(postpayDate.colSpan)}`,
                      }}
                    >
                      <p className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        {postpayDate.label}
                      </p>
                      <p
                        className={cn(
                          "mt-1 truncate text-sm font-medium tabular-nums",
                          postpayDate.isoDate
                            ? "text-foreground"
                            : "text-muted-foreground/70",
                        )}
                        title={
                          postpayDate.isoDate
                            ? `${postpayDate.value} (окончание этапа + приёмка + отсрочка)`
                            : "Укажите дату окончания этапа"
                        }
                      >
                        {postpayDate.value}
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="relative">
          <div
            ref={bodyRef}
            className={cn(
              "grid grid-cols-2 gap-x-6 gap-y-4 px-4 pt-4 transition-[max-height] duration-300 ease-out",
              expanded ? "max-h-none pb-4" : "overflow-hidden pb-2",
            )}
            style={
              expanded
                ? undefined
                : { maxHeight: RECORD_CARD_COLLAPSED_MAX_HEIGHT }
            }
          >
            {flatFields.map((field) => (
              <RecordCardFieldValue
                key={field.id}
                entity={entity}
                record={record}
                field={field}
                entities={entities}
                valueContext={valueContext}
                onOpenRelation={onOpenRelation}
              />
            ))}
          </div>

          {showToggle && !expanded ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-card to-transparent"
            />
          ) : null}
        </div>
      )}

      {showToggle ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="group/expand flex w-full items-center justify-center py-2.5"
          aria-expanded={expanded}
          aria-label={expanded ? "Свернуть" : "Показать всё"}
          title={expanded ? "Свернуть" : "Показать всё"}
        >
          <span
            className={cn(
              "h-1 w-10 rounded-full bg-primary/55 transition-[width,background-color] duration-200",
              "group-hover/expand:w-14 group-hover/expand:bg-primary",
              expanded && "bg-primary/40",
            )}
          />
        </button>
      ) : null}
    </article>
  );
}

function AddChoiceDialog({
  open,
  entityLabel,
  multiple,
  onOpenChange,
  onCreateNew,
  onPickExisting,
}: {
  open: boolean;
  entityLabel: string;
  multiple: boolean;
  onOpenChange: (open: boolean) => void;
  onCreateNew: () => void;
  onPickExisting: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Добавить запись</DialogTitle>
          <DialogDescription>
            {multiple
              ? `Создайте новый ${entityLabel} или привяжите уже существующие.`
              : `Создайте новый ${entityLabel} или привяжите уже существующий.`}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2">
          <button
            type="button"
            onClick={onCreateNew}
            className="flex w-full items-start gap-3 rounded-xl border border-border bg-background px-4 py-3.5 text-left transition-colors hover:border-foreground/20 hover:bg-muted/40"
          >
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Plus className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">
                Создать новую
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Заполнить поля и сохранить на этой вкладке
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={onPickExisting}
            className="flex w-full items-start gap-3 rounded-xl border border-border bg-background px-4 py-3.5 text-left transition-colors hover:border-foreground/20 hover:bg-muted/40"
          >
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Link2 className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">
                {multiple ? "Выбрать существующие" : "Выбрать существующую"}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {multiple
                  ? "Привязать одну или несколько записей, которые уже есть в системе"
                  : "Привязать запись, которая уже есть в системе"}
              </span>
            </span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LinkExistingDialog({
  open,
  entityId,
  excludeIds,
  relationFilter,
  entityLabel,
  multiple,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  /** Entity of the records to link — its options are read from the server. */
  entityId: string;
  /** Records already on the tab and the host record itself. */
  excludeIds: string[];
  /** Extra conditions for the candidates, e.g. paid registry rows. */
  relationFilter: ErRelationFilter | null;
  entityLabel: string;
  multiple: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (recordIds: string[]) => Promise<void>;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSelectedIds([]);
      setQuery("");
      setSearch("");
      setSaving(false);
    }
  }

  // The search narrows the list where the records are (B-08): a page of the
  // entity may hold nothing of what the user is looking for.
  useEffect(() => {
    const next = query.trim();
    const timer = window.setTimeout(
      () => setSearch(next),
      next ? LINK_EXISTING_SEARCH_DEBOUNCE_MS : 0,
    );
    return () => window.clearTimeout(timer);
  }, [query]);

  const optionsQuery = useErOptions(
    entityId,
    open
      ? {
          search: search || null,
          excludeIds,
          relationFilter,
          limit: LINK_EXISTING_PAGE_LIMIT,
        }
      : null,
  );
  const options = optionsQuery.data?.items ?? [];
  const total = optionsQuery.data?.total ?? 0;
  /** The list is being read and nothing is shown yet. */
  const firstLoad = open && optionsQuery.isPending;
  /** A read is in flight (the debounce counts too): the list shown is stale. */
  const refreshing =
    open && (search !== query.trim() || optionsQuery.isFetching);
  const failed = open && optionsQuery.isError && optionsQuery.data == null;

  const selected = new Set(selectedIds);
  const allVisibleSelected =
    options.length > 0 && options.every((option) => selected.has(option.id));

  function toggle(recordId: string) {
    if (!multiple) {
      setSelectedIds([recordId]);
      return;
    }
    setSelectedIds((current) =>
      current.includes(recordId)
        ? current.filter((id) => id !== recordId)
        : [...current, recordId],
    );
  }

  function toggleAll() {
    if (!multiple) return;
    const ids = options.map((option) => option.id);
    if (allVisibleSelected) {
      const shown = new Set(ids);
      setSelectedIds((current) => current.filter((id) => !shown.has(id)));
      return;
    }
    setSelectedIds((current) => [...new Set([...current, ...ids])]);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (saving && !nextOpen) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {multiple ? "Выбрать существующие" : "Выбрать существующую"}
          </DialogTitle>
          <DialogDescription>
            {multiple
              ? `Отметьте записи «${entityLabel}», которые нужно показать на этой вкладке.`
              : `Выберите запись «${entityLabel}», чтобы показать на этой вкладке.`}
          </DialogDescription>
        </DialogHeader>

        {firstLoad ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            Загрузка…
          </p>
        ) : failed ? (
          <ServerPageError onRetry={() => void optionsQuery.refetch()} />
        ) : options.length === 0 && !search ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            Нет доступных записей для привязки.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                value={query}
                placeholder="Поиск…"
                aria-label="Поиск записей"
                onChange={(event) => setQuery(event.target.value)}
              />
              {multiple ? (
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  disabled={refreshing || options.length === 0}
                  onClick={toggleAll}
                >
                  {allVisibleSelected ? "Снять" : "Все"}
                </Button>
              ) : null}
            </div>
            <Label className="sr-only">Записи</Label>
            {options.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                Ничего не найдено
              </p>
            ) : (
              <>
                <div
                  aria-busy={refreshing}
                  className={cn(
                    "max-h-72 overflow-y-auto rounded-xl border border-border p-1 transition-opacity",
                    refreshing && "opacity-60",
                  )}
                >
                  {options.map((option) => {
                    const checked = selected.has(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role={multiple ? "checkbox" : "radio"}
                        aria-checked={checked}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors",
                          checked
                            ? "bg-primary/8 text-foreground"
                            : "text-foreground hover:bg-muted/60",
                        )}
                        onClick={() => toggle(option.id)}
                      >
                        <span
                          className={cn(
                            "flex size-4 shrink-0 items-center justify-center border transition-colors",
                            multiple ? "rounded" : "rounded-full",
                            checked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-background",
                          )}
                          aria-hidden
                        >
                          {checked ? <Check className="size-3" /> : null}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate"
                          title={option.label}
                        >
                          {option.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {total > options.length ? (
                  <p className="text-xs text-muted-foreground">
                    Показаны первые {options.length} из{" "}
                    {total.toLocaleString("ru-RU")}. Уточните поиск.
                  </p>
                ) : null}
              </>
            )}
            {selectedIds.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Выбрано: {selectedIds.length}
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            Отмена
          </Button>
          <Button
            type="button"
            disabled={
              selectedIds.length === 0 ||
              saving ||
              firstLoad ||
              failed ||
              refreshing
            }
            onClick={() => {
              if (selectedIds.length === 0 || saving) return;
              setSaving(true);
              void onSubmit(selectedIds).finally(() => setSaving(false));
            }}
          >
            {saving
              ? "Добавление…"
              : selectedIds.length > 1
                ? `Добавить ${selectedIds.length}`
                : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecordEntityTabPanel({
  tab,
  linkedEntity,
  parentEntityId,
  parentRecordId,
  entities,
  onOpenRelation,
  readOnly: readOnlyProp = false,
  revealDespiteScope = false,
  emptyHint,
  extraRecordIds,
  createPresetValues,
  createPresetPlanLinks,
}: RecordEntityTabPanelProps) {
  const role = useCurrentRole();
  const sessionUser = useSessionUser();
  const authUserId = sessionUser?.id ?? null;
  const canCreate = canEntity(role, linkedEntity.id, "create");
  const canUpdate = canEntity(role, linkedEntity.id, "update");
  const canDelete = canEntity(role, linkedEntity.id, "delete");
  const currentUserRecordId = useCurrentUserRecordId();
  const restrictDeptToOwn = isTkpDepartmentHeadRole(role);
  const deptCalcHardReadOnly =
    isDeptCalculationsEntity(linkedEntity) &&
    isDeptCalculationsHardReadOnly(role, linkedEntity.id);
  const parentLinkFieldId =
    resolveLinkedTabParentLinkFieldId(tab, linkedEntity, parentEntityId) ??
    tab.parentLinkFieldId;
  const isSelfRef = linkedEntity.id === parentEntityId;
  const [addFlow, setAddFlow] = useState<AddFlow>("closed");
  const [dialogRecord, setDialogRecord] = useState<EntityRecord | null | "new">(
    null,
  );
  const [pendingDelete, setPendingDelete] = useState<EntityRecord | null>(null);
  /** Host record id for creating a nested-entity child under it. */
  const [nestedCreateParentId, setNestedCreateParentId] = useState<
    string | null
  >(null);
  /** Prefill hierarchy group / subgroup when creating from a table group row. */
  const [createHierarchy, setCreateHierarchy] = useState<{
    groupId: string;
    subgroupId?: string;
  } | null>(null);
  const [deptCalcReload, setDeptCalcReload] = useState(0);

  const nestedTarget = useMemo(
    () => resolveEntityTableNestedTarget(linkedEntity, entities),
    [entities, linkedEntity],
  );
  const nestedEntity = nestedTarget
    ? (entities.find((item) => item.id === nestedTarget.entityId) ??
      nestedTarget.entity)
    : null;

  const hostEntity = useMemo(
    () => entities.find((item) => item.id === parentEntityId) ?? null,
    [entities, parentEntityId],
  );

  const parentEntity = isSelfRef ? linkedEntity : hostEntity;
  // The host record is the card's own `er_record_get` answer: same query key,
  // no second request on the record page.
  const parentQuery = useErRecord(parentRecordId, parentEntity?.id ?? null);
  const parentData = parentQuery.data ?? null;
  const parentRecord = useMemo(
    () =>
      parentData?.status === "ok" && parentData.record
        ? toEntityRecord(parentData.record)
        : null,
    [parentData],
  );
  const hostLeadClosed = useHostLeadClosed(parentEntity, parentRecord);
  const hostFrozen = Boolean(
    (hostEntity && parentRecord && isRecordFrozen(hostEntity, parentRecord)) ||
    (isSelfRef && parentRecord && isRecordFrozen(linkedEntity, parentRecord)),
  );
  const hostArtifactPending =
    Boolean(parentRecordId) &&
    parentQuery.isLoading &&
    isLeadStageArtifactEntity(linkedEntity);
  const hostStageLocked =
    (hostLeadClosed || hostArtifactPending) &&
    isLeadStageArtifactEntity(linkedEntity);
  const readOnly = readOnlyProp || hostFrozen || hostStageLocked;
  /**
   * Host TKP is often view-only for GIP/chief while «Расчёты отделов» may
   * still allow correction when Role Editor grants linked `update`.
   * Зафиксированная версия расчёта остаётся только для чтения.
   */
  const hostBlocksLinkedEdit =
    hostFrozen ||
    hostStageLocked ||
    (readOnly &&
      !(
        isDeptCalculationsEntity(linkedEntity) &&
        roleCanEditDeptCalculations(role, linkedEntity.id)
      ));
  /** Parent may force read-only (task preview); ACL update gates edit/delete. */
  const canEditLinked = !hostBlocksLinkedEdit && canUpdate;
  const canMutateLinkedRecord = (record: EntityRecord) =>
    canEditLinked &&
    viewerMayEditProjectTaskRecord(linkedEntity, record, {
      authUserId,
      currentUserRecordId,
      isAdmin: isAdminRole(role),
    });
  /** View-only chrome when neither create nor update is allowed. */
  const viewOnlyChrome = hostBlocksLinkedEdit || (!canUpdate && !canCreate);
  const meetingHost =
    hostEntity != null &&
    (isTaskMeetingTracker(hostEntity) || isMeetingEntity(hostEntity));
  const meetingTabAllowsCreate =
    !meetingHost ||
    (parentRecord != null &&
      canCreateFromTaskMeetingTab({
        hostEntity,
        hostRecord: parentRecord,
        tab,
      }));
  const ownsLinkedRecords =
    isEntitySubEntity(linkedEntity) &&
    linkedEntity.parentEntityId === parentEntityId;
  const canAddLinked =
    !hostBlocksLinkedEdit &&
    canCreate &&
    !tab.disableCreate &&
    !deptCalcHardReadOnly &&
    meetingTabAllowsCreate;
  /**
   * Create stays closed on tabs like project stages, but existing records
   * can still be linked. Department calculations are spawned by the process.
   */
  const canLinkExisting =
    !hostBlocksLinkedEdit &&
    canUpdate &&
    Boolean(parentLinkFieldId) &&
    !ownsLinkedRecords &&
    !isDeptCalculationsEntity(linkedEntity) &&
    !deptCalcHardReadOnly &&
    meetingTabAllowsCreate &&
    !isTaskMeetingCreateOnlyTab(tab);
  const canOpenAdd = canAddLinked || (tab.disableCreate && canLinkExisting);
  // Stable reference: an inline `{ entity, record }` here re-creates every render
  // and would re-fire the dialog's async GIP overlay in an infinite setValues loop.
  const softFillParent = useMemo(
    () =>
      hostEntity && parentRecord
        ? { entity: hostEntity, record: parentRecord }
        : null,
    [hostEntity, parentRecord],
  );

  const extraRecordIdsKey = extraRecordIds?.join("\0") ?? "";
  /** Fields «child → parent» of the tab, the preferred one first. */
  const linkFieldIds = useMemo(
    () => resolveEntityTabParentLinkFieldIds(tab, linkedEntity, parentEntityId),
    [linkedEntity, parentEntityId, tab],
  );
  /** Besides the link fields: reverse self-links of the tab, then the caller's extras. */
  const extraIds = useMemo(() => {
    void extraRecordIdsKey;
    const preferred = linkFieldIds[0];
    const outgoing =
      isSelfRef && parentRecord && preferred
        ? parseEntityRelationIds(parentRecord.values[preferred])
        : [];
    return [
      ...new Set(
        [...outgoing, ...(extraRecordIds ?? [])].filter(
          (id) => id && id !== parentRecordId,
        ),
      ),
    ];
  }, [
    extraRecordIds,
    extraRecordIdsKey,
    isSelfRef,
    linkFieldIds,
    parentRecord,
    parentRecordId,
  ]);

  /**
   * «Просмотреть вкладки» задачи (`revealDespiteScope`): связанные записи
   * остаются на экране и вне области видимости роли, а сервер режет по
   * видимости — такие вкладки читают детей по id, как раньше. Остальные
   * вкладки — серверная страница `useEntityTabLinkedRecords`.
   */
  const storeRowsValue = useAsyncValue(async () => {
    void deptCalcReload;
    void extraRecordIdsKey;
    if (!revealDespiteScope) return EMPTY_LINKED_RECORDS;
    let ids = await collectLinkedTabRecordIds({
      tab,
      linkedEntity,
      parentEntityId,
      parentRecordId,
    });
    if (ids.length === 0) {
      ids = await collectRecordsLinkedToParent({
        childEntity: linkedEntity,
        parentEntityId,
        parentRecordId,
        host: hostEntity,
      });
    }
    if (extraRecordIds?.length) {
      ids = [...new Set([...ids, ...extraRecordIds])];
    }
    if (ids.length === 0) return EMPTY_LINKED_RECORDS;
    const fetched = await getEntityRecordsByIds(linkedEntity, ids);
    const byId = new Map(fetched.map((record) => [record.id, record]));
    // Preserve caller order (link collection, then extras).
    return ids
      .map((id) => byId.get(id))
      .filter((record): record is EntityRecord => record != null);
  }, [
    deptCalcReload,
    extraRecordIds,
    extraRecordIdsKey,
    hostEntity,
    linkedEntity,
    parentEntityId,
    parentRecordId,
    revealDespiteScope,
    tab,
  ]);
  const linked = useEntityTabLinkedRecords(
    linkedEntity,
    linkFieldIds,
    parentRecordId,
    extraIds,
    { enabled: !revealDespiteScope },
  );
  const sourceRows = revealDespiteScope
    ? storeRowsValue.status === "ready"
      ? storeRowsValue.value
      : EMPTY_LINKED_RECORDS
    : linked.records;

  // The rules that stay on the client, over the rows the server returned.
  const recordsValue = useAsyncValue(async () => {
    let rows = sourceRows.filter((record) =>
      hostEntity
        ? recordBelongsToTaskMeetingTab({
            hostEntity,
            tab,
            linkedEntity,
            record,
          })
        : true,
    );
    if (rows.length === 0) return rows;
    const sessionId = getSessionUser()?.id ?? null;
    if (restrictDeptToOwn && isDeptCalculationsEntity(linkedEntity)) {
      rows = await filterDeptCalculationRecordsForAssignee({
        entity: linkedEntity,
        records: rows,
        entities,
        assigneeUserId: currentUserRecordId ?? sessionId,
        assigneeUserIds: [currentUserRecordId, sessionId].filter(
          (id): id is string => Boolean(id),
        ),
        leadParent: softFillParent,
        restrictToOwnDepartments: true,
      });
    }
    const currentRows = await filterTkpRecalcCurrentRecords(
      linkedEntity,
      rows,
      hostEntity,
      parentRecord ?? null,
    );
    if (!isPaymentRegistryEntity(linkedEntity)) return currentRows;
    return currentRows.filter(
      (record) => !isPaymentRegistryPaidRecord(linkedEntity, record),
    );
  }, [
    currentUserRecordId,
    entities,
    hostEntity,
    linkedEntity,
    parentRecord,
    restrictDeptToOwn,
    softFillParent,
    sourceRows,
    tab,
  ]);
  const records: EntityRecord[] =
    recordsValue.status === "ready" ? recordsValue.value : EMPTY_LINKED_RECORDS;
  /** First read of the tab: a skeleton instead of «Нет записей». */
  const listPending =
    (revealDespiteScope
      ? storeRowsValue.status === "loading"
      : linked.isPending) || recordsValue.status === "loading";
  const listFailed =
    linked.isError ||
    storeRowsValue.status === "error" ||
    recordsValue.status === "error";
  /** Read the tab again: after a failed request or a department added on it. */
  const reloadList = () => {
    linked.refetch();
    void parentQuery.refetch();
    setDeptCalcReload((value) => value + 1);
  };

  const linkedRecordIds = useMemo(
    () => new Set(records.map((record) => record.id)),
    [records],
  );

  // «Выбрать существующие» reads its options from the server (B-08): the
  // records on the tab and the host record itself are excluded there.
  const linkExistingExcludeIds = useMemo(
    () => [...linkedRecordIds, parentRecordId],
    [linkedRecordIds, parentRecordId],
  );
  const linkExistingRelationFilter = useMemo(
    () => linkExistingConditions(linkedEntity),
    [linkedEntity],
  );

  const recordsDisplay = normalizeEntityRecordsDisplay(
    linkedEntity.recordsDisplay,
  );
  const recordColumns = normalizeEntityRecordColumns(
    linkedEntity.recordColumns,
  );
  const singleRecord = Boolean(tab.singleRecord);
  const tableFlat = Boolean(tab.tableFlat);
  const atSingleRecordLimit = singleRecord && records.length >= 1;
  const columnsClass =
    singleRecord || recordColumns === 1
      ? "grid-cols-1"
      : recordColumns === 3
        ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
        : "grid-cols-1 sm:grid-cols-2";

  const entityLabel =
    linkedEntity.name.trim().toLowerCase() ||
    linkedEntity.namePlural.trim().toLowerCase() ||
    "элемент";

  const dialogTitle =
    dialogRecord === "new"
      ? tab.name === "Встречи"
        ? "Новая встреча"
        : tab.name === "Задачи по итогам"
          ? "Новая задача"
          : tab.name === "Подзадачи по итогам"
            ? "Новая подзадача"
            : `Новый ${entityLabel}`
      : dialogRecord
        ? "Редактировать запись"
        : "";

  const tableParentField = tableFlat
    ? null
    : resolveEntityTableParentField(linkedEntity);
  const tableSubgroupField = tableFlat
    ? null
    : resolveEntityTableSubgroupField(linkedEntity);
  const nestedRelationGroupsSubgroup =
    isEntityTableRelationGroupsNestedSubgroup(
      tableParentField,
      tableSubgroupField,
    );

  /** Match RecordsTable: hide hierarchy columns only while the tab groups by them. */
  const linkedTableHideFieldIds = useMemo(() => {
    if (tableFlat || nestedTarget || !tableParentField) return null;
    return new Set(
      [tableParentField.id, tableSubgroupField?.id].filter((id): id is string =>
        Boolean(id),
      ),
    );
  }, [nestedTarget, tableFlat, tableParentField, tableSubgroupField]);

  const tableColumnOptions = useMemo(
    () =>
      getLinkedEntityTableColumnOptions(linkedEntity, role, {
        parentLinkFieldId,
        hideFieldIds: linkedTableHideFieldIds,
      }),
    [linkedEntity, linkedTableHideFieldIds, parentLinkFieldId, role],
  );
  const defaultHiddenColumnIds = useMemo(
    () => getDefaultHiddenEntityTableColumnIds(tableColumnOptions),
    [tableColumnOptions],
  );
  const columnPrefs = useEntityTableColumnPrefs(
    linkedEntity.id,
    defaultHiddenColumnIds,
  );
  const canOpenEntitySettings = useCanSettingsTab("entities");
  const [columnResizeMode, setColumnResizeMode] = useState(false);
  const { search, setSearch, filters, setFilters } =
    usePersistedEntityBrowseFilters(
      entityTabBrowseFilterStorageKeys({
        linkedEntityId: linkedEntity.id,
        tabId: tab.id,
        parentRecordId,
      }),
    );
  const filterPrefs = useEntityBrowseFilterPrefs(linkedEntity.id);
  // Search, filters and titles of the list run on the list's own context:
  // the server one; «Просмотреть вкладки» keeps the store context.
  const storeValueContext = useDisplayValueContext(linkedEntity);
  const listValueContext = revealDespiteScope
    ? storeValueContext
    : linked.valueContext;

  const browseFilterFields = useMemo(
    () =>
      getEntityBrowseFilterFields(linkedEntity, role).filter(
        (field) =>
          field.id !== parentLinkFieldId &&
          field.id !== tableParentField?.id &&
          field.id !== tableSubgroupField?.id,
      ),
    [
      linkedEntity,
      parentLinkFieldId,
      role,
      tableParentField,
      tableSubgroupField,
    ],
  );
  const filterFields = applyHiddenBrowseFilterFields(
    browseFilterFields,
    filterPrefs.hiddenFilterFieldIds,
  );

  const filteredRecords = useMemo(() => {
    const filtered = records.filter(
      (record) =>
        recordMatchesSearch(listValueContext, linkedEntity, record, search) &&
        recordMatchesFilters(
          listValueContext,
          linkedEntity,
          record,
          filterFields,
          filters,
        ),
    );
    if (isTaskOverdueSubjectEntity(linkedEntity)) {
      return sortTaskRecordsByOverdue(linkedEntity, filtered, {
        entities: listValueContext.entities,
        today: listValueContext.today,
      });
    }
    return filtered;
  }, [filterFields, filters, linkedEntity, listValueContext, records, search]);

  const showTableChrome =
    recordsDisplay === "table" &&
    !singleRecord &&
    !isDeptCalculationsEntity(linkedEntity);
  const showColumnVisibility = showTableChrome && tableColumnOptions.length > 0;
  const showColumnResize = showTableChrome && canOpenEntitySettings;
  const showFilterPrefs = showTableChrome && browseFilterFields.length > 0;
  const showFiltersBar = showTableChrome && filterFields.length > 0;

  const columnsAction =
    showColumnVisibility || showColumnResize ? (
      <EntityTableColumnPrefsMenu
        columns={showColumnVisibility ? tableColumnOptions : []}
        hiddenColumnIds={columnPrefs.hiddenColumnIds}
        onSetHidden={columnPrefs.setColumnHidden}
        onReset={columnPrefs.resetHiddenColumns}
        loading={columnPrefs.loading}
        visibilityDisabled={!columnPrefs.canPersist}
        showResize={showColumnResize}
        resizeMode={columnResizeMode}
        onResizeModeChange={setColumnResizeMode}
      />
    ) : null;
  const filtersAction = showFilterPrefs ? (
    <EntityBrowseFilterPrefsMenu
      fields={browseFilterFields}
      hiddenFilterFieldIds={filterPrefs.hiddenFilterFieldIds}
      onSetHidden={filterPrefs.setFilterHidden}
      onReset={filterPrefs.resetHiddenFilters}
      loading={filterPrefs.loading}
      visibilityDisabled={!filterPrefs.canPersist}
    />
  ) : null;

  const presetValues =
    dialogRecord === "new"
      ? {
          ...(createPresetValues ?? {}),
          ...(hostEntity && parentRecord
            ? taskMeetingTabPresets({
                hostEntity,
                hostRecord: parentRecord,
                tab,
                linkedEntity,
              })
            : {}),
          ...(parentLinkFieldId ? { [parentLinkFieldId]: parentRecordId } : {}),
          ...(createHierarchy && tableParentField
            ? {
                [tableParentField.id]: encodeEntityTableParentValue(
                  tableParentField,
                  createHierarchy.groupId,
                  nestedRelationGroupsSubgroup
                    ? (createHierarchy.subgroupId ?? null)
                    : null,
                ),
              }
            : {}),
          ...(createHierarchy?.subgroupId &&
          tableSubgroupField &&
          !nestedRelationGroupsSubgroup
            ? {
                [tableSubgroupField.id]: encodeEntityTableParentValue(
                  tableSubgroupField,
                  createHierarchy.subgroupId,
                ),
              }
            : {}),
        }
      : undefined;

  function openAdd() {
    if (atSingleRecordLimit || !canOpenAdd) return;
    setCreateHierarchy(null);
    // Create is closed: only existing records can be attached.
    if (!canAddLinked) {
      setAddFlow("existing");
      return;
    }
    // Without a parent link field there is nothing to «pick existing» against.
    if (
      ownsLinkedRecords ||
      !parentLinkFieldId ||
      isTaskMeetingCreateOnlyTab(tab)
    ) {
      setDialogRecord("new");
      return;
    }
    setAddFlow("choice");
  }

  function openAddInHierarchy(groupId: string, subgroupId?: string) {
    if (atSingleRecordLimit || !canAddLinked) return;
    setCreateHierarchy({
      groupId,
      ...(subgroupId != null && subgroupId !== "" ? { subgroupId } : {}),
    });
    setDialogRecord("new");
  }

  const deptCalcLeadParent = useMemo(
    () =>
      hostEntity && parentRecord
        ? { entity: hostEntity, record: parentRecord }
        : null,
    [hostEntity, parentRecord],
  );

  const deptCalcViewerUserIds = useMemo(() => {
    const sessionId = getSessionUser()?.id ?? null;
    return [currentUserRecordId, sessionId].filter((id): id is string =>
      Boolean(id),
    );
  }, [currentUserRecordId]);

  /**
   * «+ Строка» / edit on this tab only while the viewer has the same
   * pending fill task as in assignments (dept head or GIP). Browse-only
   * roles stay view-only; admins keep full edit without a task.
   */
  const deptCalcEditGrantValue =
    useAsyncValue(async (): Promise<DeptCalcTabEditGrant> => {
      if (!isDeptCalculationsEntity(linkedEntity)) {
        return { editableRecordIds: null, taskWriteParity: false };
      }
      if (
        hostFrozen ||
        (readOnly && !roleCanEditDeptCalculations(role, linkedEntity.id))
      ) {
        return { editableRecordIds: new Set(), taskWriteParity: false };
      }
      const openTasks: AutomationTask[] = await fetchAutomationTasks({
        recordId: parentRecordId,
        status: ["pending", "returned"],
      }).catch(() => []);
      return resolveDeptCalcTabEditGrant({
        role,
        deptEntity: linkedEntity,
        records,
        entities,
        leadParent: deptCalcLeadParent,
        viewerUserIds: deptCalcViewerUserIds,
        openTasks,
      });
    }, [
      deptCalcLeadParent,
      deptCalcViewerUserIds,
      entities,
      linkedEntity,
      hostFrozen,
      parentRecordId,
      readOnly,
      records,
      role,
    ]);
  // While the grant loads: view-only on dept-calc (no edit flash). Other tabs ignore.
  const deptCalcEditGrant: DeptCalcTabEditGrant =
    deptCalcEditGrantValue.status === "ready"
      ? deptCalcEditGrantValue.value
      : isDeptCalculationsEntity(linkedEntity)
        ? { editableRecordIds: new Set(), taskWriteParity: false }
        : { editableRecordIds: null, taskWriteParity: false };
  const editableDeptRecordIds = deptCalcEditGrant.editableRecordIds;
  const deptCalcTaskWriteParity = deptCalcEditGrant.taskWriteParity;
  const canAddDeptCalcDepartment =
    isDeptCalculationsEntity(linkedEntity) &&
    hostEntity != null &&
    isTkpAnalysisEntity(hostEntity) &&
    parentRecord != null &&
    !hostFrozen &&
    !readOnly &&
    (isAdminRole(role) ||
      isTkpLeadGipRole(role) ||
      (roleCanEditDeptCalculations(role, linkedEntity.id) &&
        !isTkpDepartmentHeadRole(role)));

  /** Hardcode: GIP cost summary above the departments table on TKP. */
  const tkpGipSummary =
    isDeptCalculationsEntity(linkedEntity) &&
    hostEntity &&
    parentRecord &&
    isTkpAnalysisEntity(hostEntity) ? (
      <TkpReviewHardcodeSlot
        entity={hostEntity}
        record={parentRecord}
        readOnly={readOnly}
        sections={["gip"]}
      />
    ) : null;

  // Single-record tabs already name themselves in the tab bar — a second
  // title row is noise. Add lives in the empty state when needed.
  const showSectionHeader = !singleRecord;
  const singleFilled = singleRecord && records.length > 0;

  return (
    <section
      className={cn(
        "overflow-hidden rounded-xl bg-card",
        viewOnlyChrome || singleFilled ? "border-0" : "border border-border",
      )}
    >
      {showSectionHeader ? (
        <header
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 border-b border-border",
            viewOnlyChrome ? "px-1 pb-3 pt-1" : "px-4 pb-3 pt-4",
          )}
        >
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {tab.name}
          </h2>
          <div className="flex items-center gap-2">
            {filtersAction}
            {columnsAction}
            {listPending || listFailed ? null : (
              <span className="text-sm text-muted-foreground">
                {showFiltersBar
                  ? `${filteredRecords.length} из ${records.length}`
                  : `${records.length} записей`}
              </span>
            )}
            {!atSingleRecordLimit && canOpenAdd ? (
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={openAdd}
              >
                <Plus className="size-3.5" />
                {canAddLinked ? "Добавить" : "Привязать"}
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}

      {linked.truncated ? (
        <div className={cn("pt-2", viewOnlyChrome ? "px-1" : "px-4")}>
          <ServerPageLimitPlate shown={records.length} />
        </div>
      ) : null}

      {listFailed ? (
        <ServerPageError onRetry={reloadList} />
      ) : listPending ? (
        <ServerPageSkeleton />
      ) : records.length === 0 &&
        isDeptCalculationsEntity(linkedEntity) &&
        hostEntity &&
        parentRecord ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 p-3">
          {tkpGipSummary}
          <DeptCalculationsView
            entity={linkedEntity}
            records={records}
            leadParent={deptCalcLeadParent}
            editableRecordIds={
              hostBlocksLinkedEdit ? new Set() : editableDeptRecordIds
            }
            taskWriteParity={!hostBlocksLinkedEdit && deptCalcTaskWriteParity}
            canAddDepartment={canAddDeptCalcDepartment}
            onDepartmentAdded={reloadList}
          />
        </div>
      ) : records.length === 0 ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-medium text-foreground">Нет записей</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {viewOnlyChrome || (tab.disableCreate && !canOpenAdd)
                  ? "Связанных записей пока нет."
                  : tab.disableCreate
                    ? "Привяжите существующие записи, чтобы они появились здесь."
                    : (emptyHint ??
                      (singleRecord
                        ? "Добавьте запись, чтобы она появилась здесь."
                        : "Добавьте первую запись, чтобы она появилась здесь."))}
              </p>
            </div>
            {!atSingleRecordLimit && canOpenAdd ? (
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={openAdd}
              >
                <Plus className="size-3.5" />
                {canAddLinked ? "Добавить" : "Привязать"}
              </Button>
            ) : null}
          </div>
          {tkpGipSummary ? (
            <div className="px-3 pb-3">{tkpGipSummary}</div>
          ) : null}
        </div>
      ) : recordsDisplay === "table" && !singleRecord ? (
        isDeptCalculationsEntity(linkedEntity) ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 p-3">
            {tkpGipSummary}
            <DeptCalculationsView
              entity={linkedEntity}
              records={records}
              leadParent={deptCalcLeadParent}
              editableRecordIds={
                hostBlocksLinkedEdit ? new Set() : editableDeptRecordIds
              }
              taskWriteParity={!hostBlocksLinkedEdit && deptCalcTaskWriteParity}
              canAddDepartment={canAddDeptCalcDepartment}
              onDepartmentAdded={reloadList}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-col gap-3 p-3">
            {showFiltersBar ? (
              <EntityBrowseFilters
                entity={linkedEntity}
                fields={filterFields}
                entities={entities}
                scopeRecords={records}
                search={search}
                onSearchChange={setSearch}
                filters={filters}
                onFiltersChange={setFilters}
              />
            ) : null}
            {filteredRecords.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">
                  Ничего не найдено
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Измените фильтры или сбросьте поиск
                </p>
              </div>
            ) : (
              <RecordsTable
                entity={linkedEntity}
                records={filteredRecords}
                valueContext={listValueContext}
                parentLinkFieldId={parentLinkFieldId}
                flat={tableFlat}
                hiddenColumnIds={columnPrefs.hiddenColumnIds}
                columnResizeMode={columnResizeMode}
                canMutateRecord={canMutateLinkedRecord}
                onEdit={
                  canEditLinked
                    ? (record) => {
                        if (!canMutateLinkedRecord(record)) return;
                        setDialogRecord(record);
                      }
                    : undefined
                }
                onDelete={
                  canEditLinked && canDelete
                    ? (record) => {
                        if (!canMutateLinkedRecord(record)) return;
                        setPendingDelete(record);
                      }
                    : undefined
                }
                onOpenRecord={
                  onOpenRelation
                    ? (record) => onOpenRelation(linkedEntity.id, record.id)
                    : undefined
                }
                onOpenNested={onOpenRelation}
                onCreateNestedChild={
                  !readOnly && canAddLinked && !tableFlat && nestedTarget
                    ? (hostRecordId) => setNestedCreateParentId(hostRecordId)
                    : undefined
                }
                onCreateInHierarchy={
                  !readOnly && canAddLinked && !tableFlat && tableParentField
                    ? openAddInHierarchy
                    : undefined
                }
              />
            )}
          </div>
        )
      ) : (
        <div
          className={cn(
            "grid gap-3",
            columnsClass,
            singleFilled ? "p-0" : "p-4",
          )}
        >
          {records.map((record) => (
            <RecordCard
              key={record.id}
              entity={linkedEntity}
              record={record}
              valueContext={listValueContext}
              parentEntity={hostEntity}
              parentRecord={parentRecord}
              parentLinkFieldId={parentLinkFieldId}
              single={singleRecord}
              onOpen={
                // An owned single record lives only inside its parent card.
                onOpenRelation && !(singleRecord && ownsLinkedRecords)
                  ? () => onOpenRelation(linkedEntity.id, record.id)
                  : undefined
              }
              onOpenRelation={onOpenRelation}
              onEdit={
                canEditLinked &&
                !isDeptCalculationsEntity(linkedEntity) &&
                canMutateLinkedRecord(record)
                  ? () => setDialogRecord(record)
                  : undefined
              }
              onDelete={
                canEditLinked && canDelete && canMutateLinkedRecord(record)
                  ? () => setPendingDelete(record)
                  : undefined
              }
            />
          ))}
        </div>
      )}

      {!readOnly ? (
        <>
          <AddChoiceDialog
            open={addFlow === "choice"}
            entityLabel={entityLabel}
            multiple={!singleRecord}
            onOpenChange={(open) => {
              if (!open) setAddFlow("closed");
            }}
            onCreateNew={() => {
              if (atSingleRecordLimit) {
                setAddFlow("closed");
                return;
              }
              setAddFlow("closed");
              setCreateHierarchy(null);
              setDialogRecord("new");
            }}
            onPickExisting={() => {
              if (atSingleRecordLimit) {
                setAddFlow("closed");
                return;
              }
              setAddFlow("existing");
            }}
          />

          <LinkExistingDialog
            open={addFlow === "existing"}
            entityId={linkedEntity.id}
            excludeIds={linkExistingExcludeIds}
            relationFilter={linkExistingRelationFilter}
            entityLabel={
              linkedEntity.namePlural.trim().toLowerCase() || entityLabel
            }
            multiple={!singleRecord}
            onOpenChange={(open) => {
              if (!open) setAddFlow("closed");
            }}
            onSubmit={async (recordIds) => {
              if (!parentLinkFieldId || atSingleRecordLimit) return;
              const parentLinkField = linkedEntity.fields.find(
                (field) => field.id === parentLinkFieldId,
              );
              const ids = singleRecord ? recordIds.slice(0, 1) : recordIds;
              for (const recordId of ids) {
                const record = await getEntityRecordById(
                  linkedEntity,
                  recordId,
                );
                if (!record) continue;
                const nextLink = parentLinkField?.relationMultiple
                  ? serializeEntityRelationIds([
                      ...parseEntityRelationIds(
                        record.values[parentLinkFieldId],
                      ),
                      parentRecordId,
                    ])
                  : parentRecordId;
                await updateEntityRecord(linkedEntity.id, recordId, {
                  [parentLinkFieldId]: nextLink,
                });
              }
              setAddFlow("closed");
            }}
          />

          <EntityRecordDialog
            open={dialogRecord !== null}
            onOpenChange={(open) => {
              if (!open) {
                setDialogRecord(null);
                setCreateHierarchy(null);
              }
            }}
            entity={linkedEntity}
            record={dialogRecord === "new" ? null : dialogRecord}
            entities={entities}
            softFillParent={softFillParent}
            presetValues={presetValues}
            presetPlanLinks={
              dialogRecord === "new" ? createPresetPlanLinks : undefined
            }
            hiddenFieldIds={
              parentLinkFieldId ? new Set([parentLinkFieldId]) : undefined
            }
            titleOverride={dialogRecord !== null ? dialogTitle : undefined}
            submitLabel="Сохранить"
            onOpenRelation={onOpenRelation}
            onSubmit={async (values, meta) => {
              if (dialogRecord === "new" && atSingleRecordLimit) return;
              const linkedValues = parentLinkFieldId
                ? {
                    ...values,
                    [parentLinkFieldId]: serializeEntityRelationIds([
                      ...parseEntityRelationIds(
                        dialogRecord && dialogRecord !== "new"
                          ? dialogRecord.values[parentLinkFieldId]
                          : "",
                      ),
                      parentRecordId,
                    ]),
                  }
                : values;
              const nextValues =
                dialogRecord === "new" && hostEntity && parentRecord
                  ? finalizeTaskMeetingLinkedCreate({
                      hostEntity,
                      hostRecord: parentRecord,
                      tab,
                      linkedEntity,
                      values: linkedValues,
                    })
                  : linkedValues;
              if (dialogRecord === "new") {
                if (!canCreate) return;
                const created = await createEntityRecordsWithUserSpawn(
                  linkedEntity,
                  nextValues,
                  { recordId: meta.recordId },
                );
                const primary = created[0];
                if (!primary) return;
                // Nested hierarchy: open child create right after the parent.
                if (nestedTarget) {
                  setNestedCreateParentId(primary.id);
                  return;
                }
                // A single-record tab already shows the record in place.
                if (singleRecord) return;
                // Stay on the host tab when the list is driven by calendar ids.
                if (!parentLinkFieldId && extraRecordIds) return;
                // Open the new card so the user can continue from the related entity.
                onOpenRelation?.(linkedEntity.id, primary.id);
                return;
              }
              if (dialogRecord) {
                if (!canUpdate) return;
                await updateEntityRecord(
                  linkedEntity.id,
                  dialogRecord.id,
                  nextValues,
                );
              }
            }}
          />

          {nestedEntity && nestedTarget ? (
            <EntityRecordDialog
              open={nestedCreateParentId != null}
              onOpenChange={(open) => {
                if (!open) setNestedCreateParentId(null);
              }}
              entity={nestedEntity}
              record={null}
              entities={entities}
              presetValues={
                nestedCreateParentId
                  ? { [nestedTarget.parentLinkFieldId]: nestedCreateParentId }
                  : undefined
              }
              hiddenFieldIds={new Set([nestedTarget.parentLinkFieldId])}
              titleOverride={`Новый ${
                nestedEntity.name.trim().toLowerCase() ||
                nestedTarget.label.trim().toLowerCase() ||
                "элемент"
              }`}
              submitLabel="Сохранить"
              onOpenRelation={onOpenRelation}
              onSubmit={async (values, meta) => {
                if (!nestedCreateParentId) return;
                const nextValues = {
                  ...values,
                  [nestedTarget.parentLinkFieldId]: nestedCreateParentId,
                };
                const created = await createEntityRecordsWithUserSpawn(
                  nestedEntity,
                  nextValues,
                  { recordId: meta.recordId },
                );
                const primary = created[0];
                if (primary) onOpenRelation?.(nestedEntity.id, primary.id);
              }}
            />
          ) : null}

          {ownsLinkedRecords ? (
            <RecordDeleteConfirmDialog
              open={pendingDelete != null}
              onOpenChange={(open) => {
                if (!open) setPendingDelete(null);
              }}
              entityId={linkedEntity.id}
              recordIds={pendingDelete ? [pendingDelete.id] : []}
              title="Удалить запись?"
              description={
                pendingDelete
                  ? `Вы уверены, что хотите удалить «${getRecordTitle(listValueContext, linkedEntity, pendingDelete)}»?`
                  : "Вы уверены, что хотите удалить эту запись?"
              }
              confirmLabel="Удалить"
              onConfirm={async () => {
                if (!canDelete || !pendingDelete) return;
                await removeEntityRecord(linkedEntity.id, pendingDelete.id);
              }}
            />
          ) : (
            <ConfirmDialog
              open={pendingDelete != null}
              onOpenChange={(open) => {
                if (!open) setPendingDelete(null);
              }}
              title="Убрать с вкладки?"
              description={
                pendingDelete
                  ? `Убрать «${getRecordTitle(listValueContext, linkedEntity, pendingDelete)}» с этой вкладки? Запись останется в системе.`
                  : "Убрать запись с этой вкладки? Она останется в системе."
              }
              confirmLabel="Убрать"
              onConfirm={async () => {
                if (!pendingDelete || !parentLinkFieldId) return;

                // Direct link: related → current. Reverse self-link: current → related.
                if (
                  entityRelationIncludesId(
                    pendingDelete.values[parentLinkFieldId],
                    parentRecordId,
                  )
                ) {
                  await updateEntityRecord(linkedEntity.id, pendingDelete.id, {
                    ...pendingDelete.values,
                    [parentLinkFieldId]: serializeEntityRelationIds(
                      parseEntityRelationIds(
                        pendingDelete.values[parentLinkFieldId],
                      ).filter((id) => id !== parentRecordId),
                    ),
                  });
                } else if (
                  isSelfRef &&
                  parentRecord &&
                  entityRelationIncludesId(
                    parentRecord.values[parentLinkFieldId],
                    pendingDelete.id,
                  )
                ) {
                  await updateEntityRecord(linkedEntity.id, parentRecord.id, {
                    ...parentRecord.values,
                    [parentLinkFieldId]: serializeEntityRelationIds(
                      parseEntityRelationIds(
                        parentRecord.values[parentLinkFieldId],
                      ).filter((id) => id !== pendingDelete.id),
                    ),
                  });
                }

                setPendingDelete(null);
              }}
            />
          )}
        </>
      ) : null}
    </section>
  );
}
