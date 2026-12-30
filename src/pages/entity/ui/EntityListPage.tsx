import { Loader } from "@/shared/ui/loader";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChartGantt,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  Settings,
  Table2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  SYSTEM_ENTITY_KEY_USERS,
  SYSTEM_USERS_FIELD_ROLE_ID,
  addEntityRecord,
  appendEntityRecord,
  getEntityBrowseViews,
  getCurrentUserRecordId,
  erRecordGet,
  toEntityRecord,
  getEntityViewLabel,
  inviteSystemUser,
  setSystemUserPassword,
  updateEntityRecord,
  isEntityBrowseView,
  isEntityInternal,
  hasEntityPageLayout,
  encodeEntityTableParentValue,
  isEntityTableRelationGroupsNestedSubgroup,
  resolveEntityDefaultView,
  resolveEntityTableParentField,
  resolveEntityTableSubgroupField,
  useEntityConfig,
  usePageRecordScope,
  isLeadClosed,
  viewerMayEditProjectTaskRecord,
  type Entity,
  type EntityBrowseView,
  type EntityRecord,
} from "@/entities/entity";
import {
  ROLE_EMPLOYEE_ID,
  canField,
  isAdminRole,
  useCanEntity,
  useCanExportUsers,
  useCanInviteUsers,
  useCanSettingsTab,
  useCurrentRole,
} from "@/entities/access";
import { useSessionUser } from "@/entities/session";
import { notifyError } from "@/shared/lib/notify";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import {
  entityListLocation,
  settingsLocation,
  useAppLocation,
  useAppLocationState,
  useAppNavigate,
} from "@/shared/lib/navigation";
import { todayIsoDate } from "@/shared/lib/business-days";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { EntityTimelineSettingsDialog } from "@/features/manage-entities";

const viewIcons: Record<EntityBrowseView, typeof Table2> = {
  table: Table2,
  kanban: Columns3,
  timeline: ChartGantt,
};
import {
  EntityTableColumnPrefsMenu,
  getDefaultHiddenEntityTableColumnIds,
  getEntityTableColumnOptions,
  useEntityTableColumnPrefs,
} from "@/features/entity-table-column-prefs";
import {
  EntityBrowseFilterPrefsMenu,
  useEntityBrowseFilterPrefs,
} from "@/features/entity-browse-filter-prefs";
import { getEntityBrowseFilterFields } from "./EntityBrowseFilters";
import {
  DdsRegisterView,
  DdsReportView,
  isDeptCalculationsEntity,
  isDeptCalculationsHardReadOnly,
  isPaymentRegistryEntity,
  isPaymentRegistryPaidRecord,
  notifyPaymentCalendarDdsChanged,
  saveDdsCorrection,
  useDdsHiddenRecordIds,
  useDdsRegisterBinding,
} from "@/features/hardcode";
import { EntityRecordDialog } from "./EntityRecordDialog";
import { EntityKanbanView } from "./EntityKanbanView";
import { AddRecordButton, EntityTableView } from "./EntityTableView";
import { PaymentRegistryView } from "./PaymentRegistryView";
import { DeptCalculationsView } from "./DeptCalculationsView";
import { EntityBoardView } from "./EntityBoardView";
import {
  entityBoardChromeCollapsedKey,
  entityHasBoardChrome,
  parseBoardChromeCollapsed,
} from "./entity-board-chrome";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { EntityTimelineView, TimelineScaleTabs } from "./EntityTimelineView";
import {
  ReportCellRecordsDialog,
  type ReportCellRecords,
} from "./ReportCellRecordsDialog";
import { HiddenRecordsBar } from "./HiddenRecordsBar";
import { useEntityRecordScope } from "./use-entity-record-scope";
import { useEntityBoardPage } from "./use-entity-board-page";
import { ServerPageError } from "./ServerPageLimitPlate";
import { useEntityTablePage } from "./use-entity-table-page";
import { downloadUsersExport } from "../lib/users-export";
import { parseTimelineScale, type TimelineScale } from "../lib/timeline-layout";

function PageHeader({
  title,
  description,
  titleExtra,
  actions,
  descriptionActions,
}: {
  title: string;
  description?: string;
  titleExtra?: ReactNode;
  actions?: ReactNode;
  /** Right-aligned control on the description row (under `actions`). */
  descriptionActions?: ReactNode;
}) {
  const hasDescriptionRow = Boolean(description || descriptionActions);

  return (
    <div className="flex shrink-0 flex-col gap-1">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <h1 className="truncate text-2xl font-semibold tracking-tight">
            {title}
          </h1>
          {titleExtra}
        </div>
        {actions ? <div className="shrink-0 pt-0.5">{actions}</div> : null}
      </div>
      {hasDescriptionRow ? (
        <div className="flex items-center justify-between gap-4">
          {description ? (
            <p className="min-w-0 flex-1 text-sm leading-5 text-muted-foreground">
              {description}
            </p>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          {descriptionActions ? (
            <div className="flex shrink-0 items-center">
              {descriptionActions}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The page skeleton both the config load and the page records wait behind. */
export function EntityPageSkeleton() {
  return (
    <div className="flex h-full flex-col gap-2 p-8" aria-busy="true">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <div className="h-8 w-40 animate-pulse rounded-md bg-muted/60" />
            <div className="h-8 w-36 animate-pulse rounded-md bg-muted/40" />
          </div>
          <div className="h-4 w-72 animate-pulse rounded-md bg-muted/40" />
        </div>
        <div className="h-9 w-40 animate-pulse rounded-md bg-muted/50" />
      </div>
      <div className="mt-2 h-9 w-full max-w-xl animate-pulse rounded-md bg-muted/30" />
      <div className="mt-2 h-64 animate-pulse rounded-xl border border-border bg-muted/30" />
    </div>
  );
}

type EntityListPageProps = {
  /** The entity the route resolved; the page shows its records. */
  entity: Entity;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

/**
 * Представления, которым нужны записи из стора (BF-07). Серверная таблица,
 * канбан и доска макета читают `er_records_page`; реестр ДДС и его отчёт —
 * свои RPC. Пока поток C не перевёл свои представления, скоуп остаётся
 * только там, где он реально читается.
 */
function listViewNeedsScope(
  entity: Entity,
  view: EntityBrowseView,
  ddsRegisterBound: boolean,
): boolean {
  if (view === "table") {
    return !ddsRegisterBound && isDeptCalculationsEntity(entity);
  }
  return !ddsRegisterBound; // timeline: DdsReportView записей не читает
}

export function EntityListPage({
  entity,
  onOpenRelation,
}: EntityListPageProps) {
  const { entities } = useEntityConfig();
  const entityId = entity.id;
  const isInternal = isEntityInternal(entity);
  // Вид и потребность в скоупе считаются до usePageRecordScope (BF-07):
  // если записи стора экрану не нужны — сущность целиком не загружается.
  const location = useAppLocation();
  const locationView =
    location.type === "entity" && location.entityId === entityId
      ? location.view
      : undefined;
  const views = getEntityBrowseViews(entity.views);
  const browseViews =
    views.length > 0 ? views : (["table"] as EntityBrowseView[]);
  const preferredView = resolveEntityDefaultView(entity);
  const activeView =
    locationView && browseViews.includes(locationView)
      ? locationView
      : browseViews.includes(preferredView)
        ? preferredView
        : browseViews[0];
  const ddsBinding = useDdsRegisterBinding(entityId);
  const ddsRegisterBound = ddsBinding === "register";
  const needsScope = listViewNeedsScope(entity, activeView, ddsRegisterBound);
  const { ready: pageRecordsReady } = usePageRecordScope(
    needsScope ? [entityId] : [],
  );
  const scope = useEntityRecordScope(entity);
  // Доска макета страницы (B-07): записи — серверная страница, не скоуп стора.
  // Ждём настроек ДДС: привязанная к реестру «ДДС» доску не показывает.
  const boardShown =
    ddsBinding === "generic" &&
    hasEntityPageLayout(entity) &&
    (activeView === "table" || activeView === "kanban");
  const boardPage = useEntityBoardPage({
    entity,
    entities,
    enabled: boardShown,
  });
  const boardSource = useMemo(
    () => ({
      valueContext: boardPage.valueContext,
      facets: boardPage.facets,
      labels: boardPage.labels,
      total: boardPage.totals.visible,
    }),
    [
      boardPage.facets,
      boardPage.labels,
      boardPage.totals.visible,
      boardPage.valueContext,
    ],
  );
  // The register decides what the viewer sees of the operations entity: its
  // generic views (the kanban) never show a record the register hides.
  const ddsHiddenRecordIds = useDdsHiddenRecordIds({
    entity,
    enabled: ddsRegisterBound,
  });
  const viewRecords = useMemo(() => {
    const scoped = boardShown
      ? boardPage.rows
      : ddsHiddenRecordIds
        ? scope.records.filter((record) => !ddsHiddenRecordIds.has(record.id))
        : scope.records;
    if (!isPaymentRegistryEntity(entity)) return scoped;
    return scoped.filter(
      (record) => !isPaymentRegistryPaidRecord(entity, record),
    );
  }, [boardPage.rows, boardShown, ddsHiddenRecordIds, entity, scope.records]);
  // Контейнер данных таблицы (B-05): поиск/фильтры/сортировка/страница —
  // на сервере. Доске он не нужна: её записи читает `useEntityBoardPage`.
  const parentField = resolveEntityTableParentField(entity);
  const subgroupField = resolveEntityTableSubgroupField(entity);
  const tablePage = useEntityTablePage({
    entity,
    entities,
    enabled: !ddsRegisterBound && !boardShown,
    ddsHiddenRecordIds: ddsHiddenRecordIds ?? undefined,
    hierarchy: Boolean(parentField || subgroupField),
  });
  const { go, replace, openRecord } = useAppNavigate();
  const locationState = useAppLocationState();
  const role = useCurrentRole();
  const sessionUser = useSessionUser();
  const authUserId = sessionUser?.id ?? null;
  const currentUserRecordId = getCurrentUserRecordId();
  const canReadEntity = useCanEntity(entityId, "read");
  const canCreateEntity = useCanEntity(entityId, "create");
  const canUpdateEntity = useCanEntity(entityId, "update");
  const canInvite = useCanInviteUsers();
  const canExportUsersList = useCanExportUsers(entityId);
  const canOpenEntitySettings = useCanSettingsTab("entities");
  const deptCalcBrowseReadOnly = isDeptCalculationsHardReadOnly(role, entityId);
  const canMutateRecord = useMemo(() => {
    if (!entity) return undefined;
    return (record: EntityRecord) =>
      !isLeadClosed(entity, record) &&
      viewerMayEditProjectTaskRecord(entity, record, {
        authUserId,
        currentUserRecordId,
        isAdmin: isAdminRole(role),
      });
  }, [authUserId, currentUserRecordId, entity, role]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createHierarchyGroupId, setCreateHierarchyGroupId] = useState<
    string | null
  >(null);
  const [createHierarchySubgroupId, setCreateHierarchySubgroupId] = useState<
    string | null
  >(null);
  /** Values of a copied record the create dialog opens with. */
  const [createCopyValues, setCreateCopyValues] = useState<Record<
    string,
    string
  > | null>(null);
  const [timelineSettingsOpen, setTimelineSettingsOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<EntityRecord | null>(null);
  /** What a view that asked for the edit runs once the dialog has saved. */
  const [editSaved, setEditSaved] = useState<(() => void) | null>(null);
  /** The record a DDS correction is being written for. */
  const [correctingRecord, setCorrectingRecord] = useState<EntityRecord | null>(
    null,
  );
  const [handledEditId, setHandledEditId] = useState<string | null>(null);
  const [reportCell, setReportCell] = useState<ReportCellRecords | null>(null);
  const [timelineScale, setTimelineScale] = useLocalStorageState(
    `entity-timeline-scale:${entityId}`,
    parseTimelineScale,
    "week" satisfies TimelineScale,
  );
  const [boardChromeCollapsed, setBoardChromeCollapsed] = useLocalStorageState(
    entityBoardChromeCollapsedKey(entityId),
    parseBoardChromeCollapsed,
    false,
  );
  const [columnResizeMode, setColumnResizeMode] = useState(false);
  const [usersExporting, setUsersExporting] = useState(false);
  const [ddsColumnMenuHost, setDdsColumnMenuHost] =
    useState<HTMLSpanElement | null>(null);
  const [columnResizeEntityId, setColumnResizeEntityId] = useState(entityId);
  if (columnResizeEntityId !== entityId) {
    setColumnResizeEntityId(entityId);
    setColumnResizeMode(false);
  }
  if (columnResizeMode && locationView && locationView !== "table") {
    setColumnResizeMode(false);
  }
  const tableColumnOptions = useMemo(
    () => (entity ? getEntityTableColumnOptions(entity, role) : []),
    [entity, role],
  );
  const defaultHiddenColumnIds = useMemo(
    () => getDefaultHiddenEntityTableColumnIds(tableColumnOptions),
    [tableColumnOptions],
  );
  const columnPrefs = useEntityTableColumnPrefs(
    entityId,
    defaultHiddenColumnIds,
  );
  const browseFilterFields = useMemo(
    () => (entity ? getEntityBrowseFilterFields(entity, role) : []),
    [entity, role],
  );
  const filterPrefs = useEntityBrowseFilterPrefs(entityId);

  const editRecordId = locationState?.editRecordId ?? null;

  useEffect(() => {
    if (
      !editRecordId ||
      editRecordId === handledEditId ||
      !isInternal ||
      !entity
    )
      return;
    let active = true;
    void erRecordGet(editRecordId).then((result) => {
      if (!active) return;
      setHandledEditId(editRecordId);
      setEditingRecord(
        result.status === "ok" && result.record
          ? toEntityRecord(result.record)
          : null,
      );
    });
    return () => {
      active = false;
    };
  }, [editRecordId, handledEditId, isInternal, entity]);

  useEffect(() => {
    if (!editRecordId) return;
    if (handledEditId !== editRecordId) return;
    // Drop one-shot state so refresh does not reopen the dialog.
    replace(entityListLocation(entityId));
  }, [editRecordId, handledEditId, replace, entityId]);

  if (!pageRecordsReady || (boardShown && boardPage.isPending)) {
    return <EntityPageSkeleton />;
  }
  if (boardShown && boardPage.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col p-8">
        <ServerPageError onRetry={boardPage.refetch} />
      </div>
    );
  }

  const currentEntity = entity;
  const title =
    currentEntity.namePlural.trim() ||
    currentEntity.name.trim() ||
    "Без названия";
  const pageDescription =
    currentEntity.description.trim() ||
    (isDeptCalculationsEntity(currentEntity)
      ? "Для каждого отдела видны руководитель, число подзадач, часы и итоговая сумма. Внутри отдела можно выбрать шаблон подзадачи, указать часы или фиксированную сумму и добавить комментарий."
      : undefined);
  const isUsersEntity = currentEntity.systemKey === SYSTEM_ENTITY_KEY_USERS;
  const canOpenRecord = currentEntity.fields.length > 0;
  const hasEditableFields = currentEntity.fields.some((field) =>
    canField(role, currentEntity.id, field.id, "edit"),
  );
  const allowUsersPasswordReset = isUsersEntity && canInvite;
  /** Pencil / quick-edit dialog — requires entity update + something to edit. */
  const canEditRecords =
    canOpenRecord &&
    canUpdateEntity &&
    !deptCalcBrowseReadOnly &&
    (hasEditableFields || allowUsersPasswordReset);
  // The DDS operations entity (bound in the DDS settings) shows the register
  // instead of the generic table and the DDS report instead of the timeline.
  const showDdsRegister = ddsRegisterBound && activeView === "table";
  const showDdsReport = ddsRegisterBound && activeView === "timeline";
  const canCreateRecord =
    canOpenRecord &&
    canCreateEntity &&
    !(isDeptCalculationsEntity(currentEntity) && deptCalcBrowseReadOnly) &&
    (!isUsersEntity || canInvite);

  if (!canReadEntity) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Нет доступа</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Недостаточно прав для просмотра этой сущности.
        </p>
      </div>
    );
  }

  /** Full record page (kanban / timeline / row). Internal entities use a dialog. */
  function openRecordLocal(record: EntityRecord) {
    if (isInternal) {
      if (!canEditRecords) return;
      setCreateOpen(false);
      setEditingRecord(record);
      return;
    }
    setEditingRecord(null);
    openRecord(currentEntity.id, record.id);
  }

  /** Pencil — quick-edit dialog when the role may update the record. */
  function editRecordLocal(record: EntityRecord) {
    if (!canEditRecords) return;
    if (canMutateRecord && !canMutateRecord(record)) return;
    setCreateOpen(false);
    setEditingRecord(record);
  }

  /**
   * Register rows carry only an id — load the record, then the same dialog.
   * `onSaved` runs once the dialog has saved.
   */
  function editRecordById(recordId: string, onSaved?: () => void) {
    void erRecordGet(recordId).then((result) => {
      if (result.status !== "ok" || !result.record) return;
      setEditSaved(() => onSaved ?? null);
      editRecordLocal(toEntityRecord(result.record));
    });
  }

  /** «Копировать»: the create form, prefilled; saved only by the dialog. */
  function createFromCopy(values: Record<string, string>) {
    setEditingRecord(null);
    setCreateHierarchyGroupId(null);
    setCreateHierarchySubgroupId(null);
    setCreateCopyValues(values);
    setCreateOpen(true);
  }

  /** «Исправить»: the same form, prefilled with the record; its save stands
   * in for the record instead of overwriting it. */
  function correctRecordById(recordId: string) {
    void erRecordGet(recordId).then((result) => {
      if (result.status !== "ok" || !result.record) return;
      setEditingRecord(null);
      setCorrectingRecord(toEntityRecord(result.record));
    });
  }

  const tableParentField = resolveEntityTableParentField(currentEntity);
  const tableSubgroupField = resolveEntityTableSubgroupField(currentEntity);

  const addAction = canCreateRecord ? (
    <AddRecordButton
      label={
        isDeptCalculationsEntity(currentEntity) ? "Добавить отдел" : "Добавить"
      }
      onClick={() => {
        setEditingRecord(null);
        setCreateHierarchyGroupId(null);
        setCreateHierarchySubgroupId(null);
        setCreateOpen(true);
      }}
    />
  ) : null;
  const showColumnResize =
    activeView === "table" &&
    !showDdsRegister &&
    canOpenEntitySettings &&
    !isDeptCalculationsEntity(currentEntity);
  const showColumnVisibility =
    activeView === "table" &&
    !isDeptCalculationsEntity(currentEntity) &&
    tableColumnOptions.length > 0;
  const columnsAction = showDdsRegister ? (
    <span ref={setDdsColumnMenuHost} className="contents" />
  ) : showColumnVisibility || showColumnResize ? (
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
  const showFilterPrefs =
    !isDeptCalculationsEntity(currentEntity) &&
    browseFilterFields.length > 0 &&
    (activeView === "table" ||
      activeView === "kanban" ||
      activeView === "timeline");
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
  const entitySettingsAction = canOpenEntitySettings ? (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="shrink-0"
      aria-label="Настройки сущности"
      title="Настройки сущности"
      onClick={() =>
        go(
          settingsLocation({
            tab: "entities",
            entityId: currentEntity.id,
          }),
        )
      }
    >
      <Settings className="size-4" />
    </Button>
  ) : null;
  const usersExportAction =
    isUsersEntity && canExportUsersList && canReadEntity ? (
      <Button
        type="button"
        variant="outline"
        className="shrink-0"
        disabled={usersExporting}
        onClick={() => {
          setUsersExporting(true);
          void downloadUsersExport({
            role,
            entity: currentEntity,
            entities,
            search: tablePage.search,
            filters: tablePage.filters,
            sort: tablePage.sort,
            showHidden: tablePage.showHidden,
          })
            .then((count) => {
              if (count === 0) toast.info("Нет пользователей для выгрузки");
            })
            .catch((error: unknown) => {
              notifyError("Не удалось выгрузить пользователей", error);
            })
            .finally(() => setUsersExporting(false));
        }}
      >
        <Download data-icon="inline-start" aria-hidden />
        {usersExporting ? "Выгрузка…" : "Excel"}
      </Button>
    ) : null;
  const headerActions =
    columnsAction ||
    filtersAction ||
    entitySettingsAction ||
    addAction ||
    usersExportAction ? (
      <div className="flex items-center gap-2">
        {filtersAction}
        {columnsAction}
        {usersExportAction}
        {entitySettingsAction}
        {addAction}
      </div>
    ) : null;
  const serverTable = activeView === "table" && !showDdsRegister;
  const hiddenRecordsAction = isPaymentRegistryEntity(
    currentEntity,
  ) ? undefined : boardShown ? (
    boardPage.hiddenCount > 0 || boardPage.showHidden ? (
      <HiddenRecordsBar
        count={boardPage.hiddenCount}
        showHidden={boardPage.showHidden}
        onToggle={boardPage.setShowHidden}
      />
    ) : undefined
  ) : serverTable ? (
    tablePage.hiddenCount > 0 || tablePage.showHidden ? (
      <HiddenRecordsBar
        count={tablePage.hiddenCount}
        showHidden={tablePage.showHidden}
        onToggle={tablePage.setShowHidden}
      />
    ) : undefined
  ) : activeView === "kanban" ? undefined : scope.hiddenCount > 0 ||
    scope.showHidden ? (
    <HiddenRecordsBar scope={scope} />
  ) : undefined;
  const timelineScaleAction =
    activeView === "timeline" && !showDdsReport ? (
      <TimelineScaleTabs value={timelineScale} onChange={setTimelineScale} />
    ) : null;
  const showBoardChromeToggle =
    (activeView === "table" ||
      (activeView === "kanban" && isPaymentRegistryEntity(currentEntity))) &&
    !showDdsRegister &&
    entityHasBoardChrome(currentEntity);
  const boardChromeAction = showBoardChromeToggle ? (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="text-muted-foreground"
      aria-expanded={!boardChromeCollapsed}
      onClick={() => setBoardChromeCollapsed(!boardChromeCollapsed)}
    >
      {boardChromeCollapsed ? (
        <ChevronDown data-icon="inline-start" aria-hidden />
      ) : (
        <ChevronUp data-icon="inline-start" aria-hidden />
      )}
      {boardChromeCollapsed ? "Развернуть" : "Свернуть"}
    </Button>
  ) : null;
  const descriptionActions =
    boardChromeAction || timelineScaleAction || hiddenRecordsAction ? (
      <div className="flex items-center gap-2">
        {boardChromeAction}
        {hiddenRecordsAction}
        {timelineScaleAction}
      </div>
    ) : undefined;
  const headerDescription =
    isPaymentRegistryEntity(currentEntity) &&
    showBoardChromeToggle &&
    !boardChromeCollapsed
      ? `Остатки на ${formatDateDisplay(todayIsoDate())}`
      : pageDescription;

  function renderView(view: EntityBrowseView) {
    // The DDS settings are still being read: whether this is the register,
    // the report or the generic view is not known yet — show the reading
    // itself, not the generic table for a moment.
    if (ddsBinding === "unknown" && (view === "table" || view === "timeline")) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-border bg-card shadow-xs">
          <Loader label="Загрузка…" />
        </div>
      );
    }
    if (view === "table") {
      if (showDdsRegister) {
        return (
          <DdsRegisterView
            entity={currentEntity}
            hiddenColumnIds={columnPrefs.hiddenColumnIds}
            renderColumnMenu={(options, loading) =>
              ddsColumnMenuHost &&
              createPortal(
                <EntityTableColumnPrefsMenu
                  columns={options}
                  hiddenColumnIds={columnPrefs.hiddenColumnIds}
                  onSetHidden={columnPrefs.setColumnHidden}
                  onReset={columnPrefs.resetHiddenColumns}
                  loading={columnPrefs.loading || loading}
                  visibilityDisabled={!columnPrefs.canPersist}
                />,
                ddsColumnMenuHost,
              )
            }
            onEditRecord={canEditRecords ? editRecordById : undefined}
            onCorrectRecord={canOpenRecord ? correctRecordById : undefined}
            onCopyRecord={canCreateRecord ? createFromCopy : undefined}
          />
        );
      }
      if (isDeptCalculationsEntity(currentEntity)) {
        return (
          <DeptCalculationsView
            entity={currentEntity}
            records={viewRecords}
            editableRecordIds={
              deptCalcBrowseReadOnly ? new Set<string>() : null
            }
          />
        );
      }
      const tableProps = {
        entity: currentEntity,
        records: viewRecords,
        serverPage: tablePage,
        title,
        columnResizeMode,
        hiddenColumnIds: columnPrefs.hiddenColumnIds,
        hiddenFilterFieldIds: filterPrefs.hiddenFilterFieldIds,
        onEditRecord: canEditRecords ? editRecordLocal : undefined,
        canMutateRecord,
        onOpenRecord: canOpenRecord ? openRecordLocal : undefined,
        onOpenRelation,
        onCreateChildRecord:
          canCreateRecord && tableParentField
            ? (groupValue: string, subgroupValue?: string) => {
                setEditingRecord(null);
                setCreateHierarchyGroupId(groupValue);
                setCreateHierarchySubgroupId(subgroupValue ?? null);
                setCreateOpen(true);
              }
            : undefined,
      };
      const table = hasEntityPageLayout(currentEntity) ? (
        <EntityBoardView
          {...tableProps}
          source={boardSource}
          chromeCollapsed={boardChromeCollapsed}
          onChromeCollapsedChange={setBoardChromeCollapsed}
        />
      ) : (
        <EntityTableView {...tableProps} />
      );
      if (!isPaymentRegistryEntity(currentEntity)) return table;
      return (
        <PaymentRegistryView
          entity={currentEntity}
          records={viewRecords}
          source={boardSource}
          hiddenFilterFieldIds={filterPrefs.hiddenFilterFieldIds}
          hiddenOptionIds={
            boardPage.showHidden ? null : boardPage.hiddenOptionIds
          }
          chromeCollapsed={boardChromeCollapsed}
          onChromeCollapsedChange={setBoardChromeCollapsed}
          onOpenRecord={canOpenRecord ? openRecordLocal : undefined}
          onEditRecord={canEditRecords ? editRecordLocal : undefined}
          canMutateRecord={canMutateRecord}
          onOpenRelation={onOpenRelation}
        />
      );
    }
    if (view === "timeline") {
      if (showDdsReport) {
        return (
          <DdsReportView
            entity={currentEntity}
            onBrowseRecords={setReportCell}
          />
        );
      }
      return (
        <EntityTimelineView
          entity={currentEntity}
          records={viewRecords}
          scale={timelineScale}
          hiddenFilterFieldIds={filterPrefs.hiddenFilterFieldIds}
          onOpenRecord={
            canEditRecords
              ? editRecordLocal
              : canOpenRecord
                ? openRecordLocal
                : undefined
          }
          onConfigure={() => setTimelineSettingsOpen(true)}
        />
      );
    }
    if (
      isPaymentRegistryEntity(currentEntity) &&
      hasEntityPageLayout(currentEntity)
    ) {
      return (
        <PaymentRegistryView
          entity={currentEntity}
          records={viewRecords}
          source={boardSource}
          hiddenFilterFieldIds={filterPrefs.hiddenFilterFieldIds}
          hiddenOptionIds={
            boardPage.showHidden ? null : boardPage.hiddenOptionIds
          }
          chromeCollapsed={boardChromeCollapsed}
          onChromeCollapsedChange={setBoardChromeCollapsed}
          recordsMode="kanban"
          onOpenRecord={canOpenRecord ? openRecordLocal : undefined}
          onEditRecord={canEditRecords ? editRecordLocal : undefined}
          canMutateRecord={canMutateRecord}
          onOpenRelation={onOpenRelation}
        />
      );
    }
    return (
      <EntityKanbanView
        entity={currentEntity}
        ddsHiddenRecordIds={ddsHiddenRecordIds ?? undefined}
        hiddenFilterFieldIds={filterPrefs.hiddenFilterFieldIds}
        title={title}
        onOpenRecord={canOpenRecord ? openRecordLocal : undefined}
      />
    );
  }

  const content =
    browseViews.length > 1 ? (
      <Tabs
        key={currentEntity.id}
        value={activeView}
        onValueChange={(next) => {
          if (!isEntityBrowseView(next)) return;
          // Browse views (table/kanban/…) are in-page; replace history.
          replace(entityListLocation(currentEntity.id, next));
        }}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <PageHeader
          title={title}
          description={headerDescription}
          titleExtra={
            <TabsList className="!h-8 gap-0.5 p-0.5">
              {browseViews.map((view) => {
                const Icon = viewIcons[view];
                return (
                  <TabsTrigger
                    key={view}
                    value={view}
                    className="h-full flex-none gap-1 px-2.5 text-xs font-medium"
                  >
                    <Icon className="size-3 opacity-70" aria-hidden />
                    {getEntityViewLabel(currentEntity, view)}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          }
          actions={headerActions}
          descriptionActions={descriptionActions}
        />

        {browseViews.map((view) => (
          <TabsContent
            key={view}
            value={view}
            className="mt-0 flex min-h-0 flex-1 flex-col"
          >
            {renderView(view)}
          </TabsContent>
        ))}
      </Tabs>
    ) : (
      <>
        <PageHeader
          title={title}
          description={headerDescription}
          actions={headerActions}
          descriptionActions={descriptionActions}
        />
        <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3">
          {renderView(activeView)}
        </div>
      </>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-8">
      {content}
      {ddsRegisterBound ? (
        <ReportCellRecordsDialog
          entity={currentEntity}
          cell={reportCell}
          onClose={() => setReportCell(null)}
        />
      ) : null}
      {canCreateRecord ? (
        <EntityRecordDialog
          open={createOpen}
          onOpenChange={(open) => {
            setCreateOpen(open);
            if (!open) {
              setCreateHierarchyGroupId(null);
              setCreateHierarchySubgroupId(null);
              setCreateCopyValues(null);
            }
          }}
          entity={currentEntity}
          requireAccountPassword={isUsersEntity}
          submitLabel={isUsersEntity ? "Создать аккаунт" : undefined}
          presetValues={{
            ...createCopyValues,
            ...(isUsersEntity
              ? { [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_EMPLOYEE_ID }
              : {}),
            ...(createHierarchyGroupId != null &&
            createHierarchyGroupId !== "" &&
            tableParentField
              ? {
                  [tableParentField.id]: encodeEntityTableParentValue(
                    tableParentField,
                    createHierarchyGroupId,
                    isEntityTableRelationGroupsNestedSubgroup(
                      tableParentField,
                      tableSubgroupField,
                    )
                      ? createHierarchySubgroupId
                      : null,
                  ),
                }
              : {}),
            ...(createHierarchySubgroupId != null &&
            createHierarchySubgroupId !== "" &&
            tableSubgroupField &&
            !isEntityTableRelationGroupsNestedSubgroup(
              tableParentField,
              tableSubgroupField,
            )
              ? {
                  [tableSubgroupField.id]: encodeEntityTableParentValue(
                    tableSubgroupField,
                    createHierarchySubgroupId,
                  ),
                }
              : {}),
          }}
          onSubmit={
            isUsersEntity
              ? async (values, meta) => {
                  if (!isSupabaseConfigured) {
                    await addEntityRecord(currentEntity.id, values, {
                      id: meta.recordId,
                    });
                    return;
                  }
                  const password = meta.password?.trim() ?? "";
                  if (password.length < 6) {
                    throw new Error("Пароль должен быть не короче 6 символов");
                  }
                  const record = await inviteSystemUser({
                    values,
                    password,
                  });
                  appendEntityRecord(currentEntity.id, record);
                }
              : undefined
          }
        />
      ) : null}
      {canEditRecords ? (
        <EntityRecordDialog
          open={editingRecord != null}
          onOpenChange={(open) => {
            if (!open) {
              setEditingRecord(null);
              setEditSaved(null);
            }
          }}
          entity={currentEntity}
          record={editingRecord}
          allowAccountPasswordReset={allowUsersPasswordReset}
          onOpenRelation={onOpenRelation}
          onSubmit={
            isUsersEntity && editingRecord
              ? async (values, meta) => {
                  await updateEntityRecord(
                    currentEntity.id,
                    editingRecord.id,
                    values,
                  );
                  const password = meta.password?.trim() ?? "";
                  if (allowUsersPasswordReset && password.length >= 6) {
                    await setSystemUserPassword(editingRecord.id, password);
                  }
                }
              : editSaved && editingRecord
                ? async (values) => {
                    await updateEntityRecord(
                      currentEntity.id,
                      editingRecord.id,
                      values,
                    );
                    editSaved();
                  }
                : undefined
          }
        />
      ) : null}
      {canOpenRecord ? (
        <EntityRecordDialog
          open={correctingRecord != null}
          onOpenChange={(open) => {
            if (!open) setCorrectingRecord(null);
          }}
          entity={currentEntity}
          record={correctingRecord}
          titleOverride="Исправить операцию"
          submitLabel="Исправить"
          showPlanLinks={false}
          onOpenRelation={onOpenRelation}
          onSubmit={async (values) => {
            if (!correctingRecord) return;
            const result = await saveDdsCorrection(
              { userId: getCurrentUserRecordId() },
              correctingRecord.id,
              values,
            );
            // Saving again from the same level updates the standing correction.
            for (const record of result.records) {
              appendEntityRecord(currentEntity.id, record);
            }
            notifyPaymentCalendarDdsChanged();
          }}
        />
      ) : null}
      <EntityTimelineSettingsDialog
        open={timelineSettingsOpen}
        onOpenChange={setTimelineSettingsOpen}
        entity={currentEntity}
      />
    </div>
  );
}
