import { toast } from "sonner";
import { AsyncValue } from "@/shared/ui/async-value";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useMemo, useState, type ReactNode } from "react";
import {
  recordLocation,
  useAppLocation,
  useAppNavigate,
} from "@/shared/lib/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  Copy,
  Link2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { RecordLink } from "@/shared/ui/app-location-link";
import { RecordCreatedAtMeta } from "./RecordCreatedAtMeta";
import { RecordDeleteConfirmDialog } from "./RecordDeleteConfirmDialog";
import { useEnsureAutomationTimeHours } from "./use-automation-time-hours";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { cn } from "@/shared/lib/cn";
import { isEmptyRichText } from "@/shared/lib/rich-text";
import { RichTextContent } from "@/shared/ui/rich-text-content";
import {
  canField,
  canTab,
  canViewRecordForDataScope,
  canViewRecordForLegalEntitiesAllowingOwn,
  isAdminRole,
  useCanEntity,
  useCanInviteUsers,
  canEntity,
  useCurrentRole,
  useDisplayValueContext,
} from "@/entities/access";
import {
  fetchAutomationTasks,
  filterSelectableListOptions,
  getSelectableStageOptionIds,
  type AutomationTask,
} from "@/entities/automation";
import { RecordAutomationTasksPanel } from "@/features/automation-tasks";
import {
  addEntityRecord,
  ENTITY_FIELD_GROUP_COLUMNS,
  ENTITY_OVERVIEW_TAB_ID,
  getCurrentUserRecordId,
  getEntityRecordCopyValues,
  formatEntityScalarFieldValue,
  formatRecordFieldValue,
  getEntityContactHref,
  getEntityFieldDisplayName,
  getEntityFieldGroupArea,
  getEntityFieldGroupName,
  getEntityFieldTabId,
  resolvePrimaryEntityFieldGroups,
  getEntityHeaderField,
  getEntityListOptions,
  getEntityListParentField,
  getRecordFieldIds,
  isEntityComputedListField,
  getEntityParentLinkField,
  getEntityRelationTargetId,
  getEntityUrlHref,
  getVisibleListOptions,
  groupEntityFields,
  isEntityFieldVisibleByConditions,
  isEntityTabVisibleByConditions,
  isEntityFieldVisibleOnRecord,
  isEntityTabVisibleOnRecord,
  resolveHiddenTabFieldGroups,
  isEntityAutomationTasksTab,
  isEntityChecklistTab,
  isEntityFilesTab,
  isEntityHistoryTab,
  isEntityTimeSessionsTab,
  isEntityMirrorTab,
  isRoleConfigurableTab,
  getEntityRecordTitle,
  isEntityNameField,
  isEntityRecordsTab,
  isEntityFieldGroupTitleHidden,
  isEntityMetricsFieldGroup,
  isEntityTabWithLinkedEntity,
  isRecordValueDecorated,
  resolveEntityLookupTarget,
  ListSelect,
  ListValueDisplay,
  OverflowCommaLabels,
  PRIMARY_ENTITY_FIELD_GROUP,
  RecordValue,
  RecordFileValue,
  removeEntityRecord,
  parseEntityListValueIds,
  parseEntityRelationIds,
  filterEntityFieldGroupsForTab,
  collectRelationLabelRefs,
  resolveRelationRecordLabel,
  resolveEntityListFieldPresentation,
  SYSTEM_ENTITY_KEY_USERS,
  setSystemUserPassword,
  updateEntityRecord,
  useEnsureRecordsByIds,
  useEntityConfig,
  useEntityForRecord,
  useEntityValueContext,
  isMeetingRecord,
  isTaskMeetingTabVisibleOnRecord,
  isViewerProjectTaskSetter,
  resolveTaskMeetingHeaderField,
  taskMeetingSaveBlockReason,
  viewerMayEditProjectTaskRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import {
  DealCardHardcodeSlot,
  DealFinanceSummary,
  DealLinkedTabExtras,
  getDealCardSection,
  isDealsEntity,
  isDeptCalculationsEntity,
  isProjectGanttHardcodeTab,
  isProjectsEntity,
  findLeadParentField,
  isPaymentRegistryActionsHardcodeTab,
  isRelatedLeadsHardcodeTab,
  isStagePaymentsHardcodeTab,
  isTkpPriceHardcodeTab,
  ProjectGanttHardcodeSlot,
  resolveDealCardVisibility,
  resolveProjectGanttVisibility,
  resolveTkpReviewCostVisibility,
  PaymentRegistryActionsSlot,
  RelatedLeadParentBanner,
  RelatedLeadsTab,
  CompletedLeadBanner,
  useLeadStageViewOnly,
  TkpRecalcFrozenBanner,
  TkpRecalcHistoryTab,
  TkpRecalcProtocolChanges,
  StagePaymentsHardcodeSlot,
  TkpReviewHardcodeSlot,
  useEnsureLeadTkpDepartments,
  useEnsureTkpFinanceIndicators,
  withDealCardHardcodeTabs,
  withProjectGanttHardcodeTab,
  excludePaymentRegistryPaidStatusOptions,
  withPaymentRegistryActionsHardcodeTab,
  withRelatedLeadsHardcodeTab,
  withTkpRecalcHistoryHardcodeTab,
  isTkpRecalcHistoryHardcodeTab,
  isRecordFrozen,
  withStagePaymentsHardcodeTab,
  withTkpPriceHardcodeTab,
  type ReceiptDraft,
  EmployeePayrollPanel,
  isEmployeePaymentRequest,
  isUsersPayrollTab,
  PaymentRequestFillButton,
} from "@/features/hardcode";
import { EntityRecordDialog } from "./EntityRecordDialog";
import { RecordEntityTabPanel } from "./RecordEntityTabPanel";
import { useRecordListChange } from "./use-record-list-change";
import { useRecordTimers } from "./use-record-timers";
import { RecordTimer } from "./RecordTimer";
import { CreateRecordChatButton } from "@/features/messenger-crm-chat";
import { RecordChecklistTabPanel } from "./RecordChecklistTabPanel";
import { RecordFilesTabPanel } from "./RecordFilesTabPanel";
import { RecordHistoryTabPanel } from "./RecordHistoryTabPanel";
import { RecordMirrorTabPanel } from "./RecordMirrorTabPanel";
import { RecordNotesTabPanel } from "./RecordNotesTabPanel";
import { RecordTimeSessionsTabPanel } from "./RecordTimeSessionsTabPanel";
import { UserPrimaryProfileCard } from "./UserPrimaryProfileCard";

const RECORD_FIELD_ROW_HEIGHT = 44;
const RECORD_FIELD_GAP = 12;
const CONTACT_LINK_CLASS =
  "cursor-default truncate text-sm font-medium text-primary underline-offset-2 hover:underline";

function RecordContactValue({
  type,
  value,
  className,
}: {
  type: "phone" | "email" | "url";
  value: string;
  className?: string;
}) {
  const display = formatEntityScalarFieldValue(type, value);
  const empty = display === "—";
  const href = empty
    ? null
    : type === "url"
      ? getEntityUrlHref(value)
      : getEntityContactHref(type, value);

  if (!href) {
    return (
      <span
        className={cn(
          empty ? "text-muted-foreground/70" : "text-foreground",
          className,
        )}
      >
        {display}
      </span>
    );
  }

  return (
    <a
      href={href}
      className={cn(CONTACT_LINK_CLASS, className)}
      title={display}
      {...(type === "url"
        ? { target: "_blank", rel: "noopener noreferrer" }
        : {})}
    >
      {display}
    </a>
  );
}

function RecordFieldCell({
  label,
  value,
  multiline = false,
}: {
  label?: string;
  value: string;
  multiline?: boolean;
}) {
  const empty =
    value === "—" || (multiline ? isEmptyRichText(value) : !value.trim());
  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full min-w-0 flex-col gap-1",
        multiline ? "justify-start pt-0.5" : "justify-center",
      )}
    >
      {label ? (
        <p className="shrink-0 truncate text-[11px] font-medium text-muted-foreground">
          {label}
        </p>
      ) : null}
      {empty ? (
        <p className="w-full text-sm text-muted-foreground/70">—</p>
      ) : multiline ? (
        <div className="min-h-0 w-full flex-1 overflow-auto text-foreground">
          <RichTextContent value={value} />
        </div>
      ) : (
        <p
          className="w-full truncate text-sm font-medium text-foreground"
          title={value}
        >
          {value}
        </p>
      )}
    </div>
  );
}

function RecordFieldGroup({
  title,
  columns = 4,
  dense = false,
  metrics = false,
  span,
  children,
}: {
  title?: string;
  columns?: number;
  dense?: boolean;
  /** «Показатели»: auto-fit tiles instead of the field grid. */
  metrics?: boolean;
  span?: number;
  children: ReactNode;
}) {
  return (
    <section
      className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card"
      style={span ? { gridColumn: `span ${span}` } : undefined}
    >
      {title ? (
        <header className="flex h-9 shrink-0 items-center border-b border-border bg-muted/40 px-4">
          <h2 className="min-w-0 truncate text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {title}
          </h2>
        </header>
      ) : null}
      <div
        className={cn(
          // Content-sized grid (not flex-1/min-h-0): tall fields like
          // relationGroups must grow rows instead of painting over neighbors.
          "grid w-full content-start",
          metrics ? "min-h-0 flex-1 p-3" : "px-4 py-3",
          (metrics || dense) && "[grid-auto-flow:dense]",
        )}
        style={{
          gap: metrics ? 8 : RECORD_FIELD_GAP,
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridAutoRows: metrics
            ? "auto"
            : `minmax(${RECORD_FIELD_ROW_HEIGHT}px, auto)`,
        }}
      >
        {children}
      </div>
    </section>
  );
}

function RecordMetricTile({
  ctx,
  entity,
  record,
  field,
}: {
  ctx: EntityValueContext;
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
}) {
  return (
    <div
      data-col-span={fieldColSpanOf(field.colSpan)}
      style={fieldGridItemStyle(field.colSpan, 1)}
      className="flex h-full min-h-0 min-w-0 flex-col justify-center gap-1.5 rounded-lg bg-muted/40 px-3 py-2.5"
    >
      <p className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {getEntityFieldDisplayName(field)}
      </p>
      <RecordValue
        ctx={ctx}
        entity={entity}
        record={record}
        field={field}
        className="text-xl font-semibold tracking-tight tabular-nums"
      />
    </div>
  );
}

/**
 * Related record to open from the page title — parent link, protocol relation,
 * or any single relation whose label matches the title (name often mirrors parent).
 */
function resolveRecordTitleOpenTarget(
  entity: Entity,
  record: EntityRecord,
  entities: Entity[],
  title: string,
  ctx?: EntityValueContext,
): { entityId: string; recordId: string } | null {
  const parentLink = getEntityParentLinkField(entity);
  if (parentLink) {
    const targetId = getEntityRelationTargetId(parentLink);
    const recordId = parseEntityRelationIds(record.values[parentLink.id])[0];
    if (
      targetId &&
      recordId &&
      !(targetId === entity.id && recordId === record.id)
    ) {
      return { entityId: targetId, recordId };
    }
  }

  const titleNorm = title.trim().toLocaleLowerCase("ru");
  const softNameHits: Array<{ entityId: string; recordId: string }> = [];

  for (const field of entity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    if (field.type === "relation" && field.relationMultiple) continue;
    const targetId =
      field.type === "belonging" ? entity.id : getEntityRelationTargetId(field);
    if (!targetId) continue;
    const ids = parseEntityRelationIds(record.values[field.id] ?? "");
    if (ids.length !== 1) continue;
    const recordId = ids[0]!;
    if (targetId === entity.id && recordId === record.id) continue;

    const target =
      field.type === "belonging"
        ? entity
        : (entities.find((item) => item.id === targetId) ?? null);
    const label =
      resolveRelationRecordLabel(target, recordId, entities, ctx)
        ?.trim()
        .toLocaleLowerCase("ru") ?? "";
    if (titleNorm && label === titleNorm) {
      return { entityId: targetId, recordId };
    }

    const fieldName = getEntityFieldDisplayName(field)
      .trim()
      .toLocaleLowerCase("ru");
    if (fieldName.includes("протокол") || fieldName.includes("родител")) {
      softNameHits.push({ entityId: targetId, recordId });
    }
  }

  return softNameHits[0] ?? null;
}

function RecordToolbar({
  onBack,
  entityLabel,
  title,
  titleOpenTarget,
  onTitleOpen,
  actions,
  extra,
  iconActions,
  onEdit,
  onDelete,
  onDuplicate,
  editLabel = "Редактировать",
  deleteLabel = "Удалить",
}: {
  onBack: () => void;
  /** Current entity caption — shown inline as «Сущность: название». */
  entityLabel?: string;
  title?: string;
  /** Related record opened from the title (real href for new tab). */
  titleOpenTarget?: { entityId: string; recordId: string } | null;
  /** Open related parent / protocol from the title. */
  onTitleOpen?: () => void;
  /** Extra controls shown before the header field (e.g. timer). */
  actions?: ReactNode;
  extra?: ReactNode;
  /** Icon buttons left of edit/delete (e.g. chat). */
  iconActions?: ReactNode;
  onEdit?: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  editLabel?: string;
  deleteLabel?: string;
}) {
  const heading = (
    <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight text-foreground">
      {entityLabel ? (
        <>
          <span className="font-medium text-muted-foreground">
            {entityLabel}:
          </span>
          {title ? (
            <>
              {" "}
              <span className="text-foreground">{title}</span>
            </>
          ) : null}
        </>
      ) : (
        (title ?? null)
      )}
    </h1>
  );

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          aria-label="Назад"
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        {entityLabel || title ? (
          onTitleOpen && title && titleOpenTarget ? (
            <RecordLink
              entityId={titleOpenTarget.entityId}
              recordId={titleOpenTarget.recordId}
              onNavigate={onTitleOpen}
              title="Открыть связанную запись"
              aria-label={`Открыть связанную запись «${title}»`}
              className="group/title flex min-w-0 items-center gap-1.5 text-left"
            >
              <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight transition-colors group-hover/title:text-primary group-hover/title:underline group-hover/title:underline-offset-4">
                {entityLabel ? (
                  <>
                    <span className="font-medium text-muted-foreground transition-colors group-hover/title:text-primary/80">
                      {entityLabel}:
                    </span>{" "}
                    <span>{title}</span>
                  </>
                ) : (
                  title
                )}
              </h1>
              <ArrowUpRight
                className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/title:text-primary"
                aria-hidden
              />
            </RecordLink>
          ) : (
            heading
          )
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        {extra}
        {iconActions || onEdit || onDelete ? (
          <div className="flex items-center gap-0.5">
            {iconActions}
            {onEdit ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-foreground"
                aria-label={editLabel}
                onClick={onEdit}
              >
                <Pencil />
              </Button>
            ) : null}
            {onDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-foreground hover:text-destructive"
                aria-label={deleteLabel}
                onClick={onDelete}
              >
                <Trash2 />
              </Button>
            ) : null}
            {onDuplicate ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-foreground"
                      aria-label="Ещё"
                    />
                  }
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onClick={onDuplicate}>
                    <Copy />
                    Дублировать запись
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type EntityRecordPageProps = {
  entity: Entity;
  record: EntityRecord;
  /**
   * Серверный контекст значений из `er_record_get` (BF-12): запись, её
   * related-записи и labels уже в ответе — стор не читается. Без пропса
   * карточка работает по-старому, от контекста стора.
   */
  serverValueContext?: EntityValueContext;
  onBack: () => void;
  /** After delete — replace URL to list (do not use history.back). */
  onDeleted?: () => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

const GRID_COLUMNS = 4;
const MAX_ROW_SPAN = 3;
const HEADER_FIELD_SLOT_WIDTH = "16rem";
const LIST_HEADER_SLOT_WIDTH = "15rem";
const RELATION_HEADER_SLOT_WIDTH = HEADER_FIELD_SLOT_WIDTH;

function fieldColSpanOf(value: number | string | undefined) {
  const span = typeof value === "string" ? Number(value) : (value ?? 1);
  return Math.min(GRID_COLUMNS, Math.max(1, Number.isFinite(span) ? span : 1));
}

function fieldRowSpanOf(value: number | string | undefined) {
  const span = typeof value === "string" ? Number(value) : (value ?? 1);
  return Math.min(MAX_ROW_SPAN, Math.max(1, Number.isFinite(span) ? span : 1));
}

function fieldGridItemStyle(colSpan: number, rowSpan: number) {
  return {
    gridColumn: `span ${fieldColSpanOf(colSpan)}`,
    gridRow: `span ${fieldRowSpanOf(rowSpan)}`,
  };
}

function HeaderFieldShell({
  label,
  title,
  children,
}: {
  label?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      style={{ width: HEADER_FIELD_SLOT_WIDTH }}
      className="flex h-9 shrink-0 items-center gap-2.5 overflow-hidden rounded-full border border-border/50 bg-muted/35 px-3"
      title={title}
    >
      {label ? (
        <>
          <span className="max-w-[42%] shrink-0 truncate text-[11px] font-medium tracking-wide text-muted-foreground">
            {label}
          </span>
          <span className="h-3.5 w-px shrink-0 bg-border/80" aria-hidden />
        </>
      ) : null}
      {children}
    </div>
  );
}

function RecordHeaderField({
  ctx,
  record,
  field,
  value,
  values = {},
  entity,
  entities = [],
  pendingTasks = [],
  onListChange,
  onOpenRelation,
}: {
  ctx: EntityValueContext;
  record: EntityRecord;
  field: EntityField;
  value: string | undefined;
  values?: Record<string, string | undefined>;
  entity: Entity;
  entities?: Entity[];
  pendingTasks?: readonly AutomationTask[];
  onListChange?: (fieldId: string, optionId: string) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const label = field.name.trim();
  const accessibleName = getEntityFieldDisplayName(field);
  const parentField = getEntityListParentField(entity, field);
  const parentValue = parentField ? values[parentField.id] : undefined;
  const visibleListOptions = excludePaymentRegistryPaidStatusOptions(
    entity,
    field,
    getVisibleListOptions(field, parentValue, parentField, entities),
  );
  const computedList =
    field.type === "list" && isEntityComputedListField(field);
  const listValue = computedList
    ? (getRecordFieldIds(ctx, entity, record, field)[0] ?? "")
    : (value ?? "");
  const listOptions = filterSelectableListOptions(
    visibleListOptions,
    getSelectableStageOptionIds({
      entityId: entity.id,
      field,
      currentOptionId: listValue,
      values,
      pendingTasks,
    }),
  );
  const listPresentation = resolveEntityListFieldPresentation(field, entities);
  const listDisabled =
    parentField != null && parseEntityListValueIds(parentValue).length === 0;

  if (field.type === "list") {
    const selected = getEntityListOptions(listOptions, listValue);
    const empty = selected.length === 0;
    const primary = selected[0] ?? null;
    const display = empty ? "—" : selected.map((item) => item.name).join(", ");
    const fullTitle = empty
      ? undefined
      : label
        ? `${label}: ${display}`
        : display;
    const showColors = listPresentation.listUseColors;
    const accent = showColors ? primary?.color : null;
    const interactive =
      Boolean(onListChange) && !listPresentation.listFixed && !computedList;
    const valueLabels = selected.map((item) => item.name);
    const fieldLabelNode = label ? (
      <span className="truncate text-[10px] leading-none font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
    ) : null;

    const valueBlock = empty ? (
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-left">
        {fieldLabelNode}
        <span className="truncate text-sm leading-none font-semibold tracking-tight text-muted-foreground/65">
          —
        </span>
      </span>
    ) : (
      <OverflowCommaLabels
        labels={valueLabels}
        className="w-full min-w-0"
        textClassName="text-sm leading-none font-semibold tracking-tight text-foreground"
        leading={fieldLabelNode}
        stretchMore
      />
    );

    return (
      <div
        style={{ width: LIST_HEADER_SLOT_WIDTH }}
        className={cn(
          "flex h-10 shrink-0 items-center gap-2.5 overflow-hidden rounded-xl border px-3 transition-colors",
          empty
            ? "border-border/50 bg-muted/30"
            : "border-border/60 bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]",
          interactive &&
            !listDisabled &&
            "hover:border-primary/35 hover:bg-primary/[0.04]",
        )}
        title={interactive ? undefined : fullTitle}
        aria-label={fullTitle ?? accessibleName}
      >
        {showColors ? (
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-full",
              accent ? "ring-1 ring-black/5" : "bg-muted",
            )}
            style={accent ? { backgroundColor: `${accent}22` } : undefined}
            aria-hidden
          >
            <span
              className={cn(
                "size-2 rounded-full",
                !accent && "bg-muted-foreground/50",
              )}
              style={accent ? { backgroundColor: accent } : undefined}
            />
          </span>
        ) : null}
        {interactive ? (
          <ListSelect
            options={listOptions}
            value={listValue}
            allowEmpty={!field.required}
            allowOther={field.listAllowOther && !listPresentation.listMultiple}
            multiple={listPresentation.listMultiple}
            showColors={showColors}
            disabled={listDisabled}
            variant="plain"
            emptyLabel="—"
            aria-label={accessibleName}
            className={cn(
              "h-auto min-h-0 w-full min-w-0 gap-2 rounded-none border-0 bg-transparent p-0 shadow-none",
              "data-[size=default]:h-auto data-[size=sm]:h-auto",
              "hover:bg-transparent dark:hover:bg-transparent data-popup-open:bg-transparent dark:data-popup-open:bg-transparent",
              "[&_svg:not([class*='size-'])]:size-3.5 [&_svg]:text-muted-foreground [&_svg]:opacity-60",
              "*:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1",
            )}
            onChange={(next) => onListChange?.(field.id, next)}
            triggerContent={valueBlock}
          />
        ) : (
          valueBlock
        )}
      </div>
    );
  }

  if (field.type === "relation") {
    const targetId = getEntityRelationTargetId(field);
    const target = targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
    const relationIds = parseEntityRelationIds(value);
    const labels = relationIds.map(
      (recordId) =>
        resolveRelationRecordLabel(target, recordId, entities, ctx) ??
        "Без названия",
    );
    const empty = relationIds.length === 0 || !targetId;
    const primaryLabel = empty ? "—" : (labels[0] ?? "Без названия");
    const extraCount = Math.max(0, labels.length - 1);
    const fullTitle = empty
      ? undefined
      : label
        ? `${label}: ${labels.join(", ")}`
        : labels.join(", ");
    const canOpen =
      !empty &&
      targetId != null &&
      relationIds.length > 0 &&
      onOpenRelation != null;
    const primaryRecordId = relationIds[0];

    const content = (
      <>
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Link2 className="size-3.5" aria-hidden />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-left">
            {label ? (
              <span className="truncate text-left text-[10px] leading-none font-medium tracking-wide text-muted-foreground uppercase">
                {label}
              </span>
            ) : null}
            <span
              className={cn(
                "min-w-0 truncate text-left text-sm leading-none font-semibold tracking-tight",
                empty ? "text-muted-foreground/65" : "text-foreground",
              )}
            >
              {primaryLabel}
            </span>
          </span>
          {extraCount > 0 ? (
            <span className="flex shrink-0 self-stretch items-center rounded-md bg-muted px-1.5 text-[10px] leading-none font-semibold text-muted-foreground tabular-nums">
              +{extraCount}
            </span>
          ) : null}
        </span>
        {canOpen ? (
          <ArrowUpRight
            className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover/relation:text-foreground"
            aria-hidden
          />
        ) : null}
      </>
    );

    const shellClass = cn(
      "group/relation flex h-10 w-full shrink-0 items-center gap-2.5 overflow-hidden rounded-xl border px-3 text-left transition-colors",
      empty
        ? "border-border/50 bg-muted/30"
        : "border-border/60 bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]",
      canOpen &&
        "cursor-pointer hover:border-primary/35 hover:bg-primary/[0.04]",
    );

    if (canOpen && targetId && primaryRecordId) {
      return (
        <RecordLink
          entityId={targetId}
          recordId={primaryRecordId}
          onNavigate={() => onOpenRelation?.(targetId, primaryRecordId)}
          style={{ width: RELATION_HEADER_SLOT_WIDTH }}
          className={shellClass}
          title={fullTitle}
          aria-label={
            label
              ? `Открыть «${primaryLabel}» (${label})`
              : `Открыть «${primaryLabel}»`
          }
        >
          {content}
        </RecordLink>
      );
    }

    return (
      <div
        style={{ width: RELATION_HEADER_SLOT_WIDTH }}
        className={shellClass}
        title={fullTitle}
      >
        {content}
      </div>
    );
  }

  const display = formatRecordFieldValue(ctx, entity, record, field);
  const empty = display === "—";
  const isContact =
    field.type === "phone" || field.type === "email" || field.type === "url";

  return (
    <HeaderFieldShell
      label={label || undefined}
      title={empty ? undefined : label ? `${label}: ${display}` : display}
    >
      {isRecordValueDecorated(field, entity) ? (
        <RecordValue
          ctx={ctx}
          entity={entity}
          record={record}
          field={field}
          className="min-w-0 flex-1 text-sm font-semibold tracking-tight"
        />
      ) : isContact && !empty ? (
        <RecordContactValue
          type={
            field.type === "phone"
              ? "phone"
              : field.type === "email"
                ? "email"
                : "url"
          }
          value={value ?? ""}
          className="min-w-0 flex-1 text-sm font-semibold tracking-tight"
        />
      ) : (
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-semibold tracking-tight",
            empty ? "text-muted-foreground/65" : "text-foreground",
          )}
        >
          {display}
        </span>
      )}
    </HeaderFieldShell>
  );
}

function RecordFieldDisplay({
  ctx,
  record,
  field,
  value,
  values = {},
  entity,
  entities = [],
  hideLabel = false,
  onListChange,
  onOpenRelation,
}: {
  ctx: EntityValueContext;
  record: EntityRecord;
  field: EntityField;
  value: string | undefined;
  values?: Record<string, string | undefined>;
  entity: Entity;
  entities?: Entity[];
  hideLabel?: boolean;
  onListChange?: (fieldId: string, optionId: string) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const accessibleName = getEntityFieldDisplayName(field);
  const label = hideLabel ? undefined : accessibleName;
  if (isRecordValueDecorated(field, entity)) {
    const lookupTarget = resolveEntityLookupTarget(entity, field, entities);
    const tall =
      field.type === "relationGroups" ||
      lookupTarget?.field.type === "relationGroups";

    // Lookup through a relation → open the related record(s).
    if (
      field.type === "lookup" &&
      field.lookup &&
      onOpenRelation &&
      lookupTarget
    ) {
      const bridge = entity.fields.find(
        (item) => item.id === field.lookup!.relationFieldId,
      );
      if (bridge?.type === "relation") {
        const bridgeTargetId = getEntityRelationTargetId(bridge);
        const relationIds = parseEntityRelationIds(
          record.values[bridge.id] ?? "",
        );
        if (bridgeTargetId && relationIds.length > 0) {
          const display = formatRecordFieldValue(ctx, entity, record, field);
          const empty = !display || display === "—";
          return (
            <div
              className={cn(
                "flex w-full min-w-0 flex-col gap-1",
                tall
                  ? "min-h-0 justify-start py-0.5"
                  : "h-full min-h-0 justify-center",
              )}
            >
              {label ? (
                <p className="truncate text-[11px] font-medium text-muted-foreground">
                  {label}
                </p>
              ) : null}
              {empty ? (
                <p className="w-full text-sm text-muted-foreground/70">—</p>
              ) : relationIds.length === 1 ? (
                <RecordLink
                  entityId={bridgeTargetId}
                  recordId={relationIds[0]!}
                  onNavigate={() =>
                    onOpenRelation(bridgeTargetId, relationIds[0]!)
                  }
                  className="w-full truncate text-left text-sm font-medium text-primary underline-offset-2 hover:underline"
                >
                  {display}
                </RecordLink>
              ) : (
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {relationIds.map((recordId) => {
                    const itemLabel =
                      resolveRelationRecordLabel(
                        lookupTarget.entity,
                        recordId,
                        entities,
                        ctx,
                      ) ?? display;
                    return (
                      <RecordLink
                        key={recordId}
                        entityId={bridgeTargetId}
                        recordId={recordId}
                        onNavigate={() =>
                          onOpenRelation(bridgeTargetId, recordId)
                        }
                        className="truncate text-sm font-medium text-primary underline-offset-2 hover:underline"
                      >
                        {itemLabel}
                      </RecordLink>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }
      }
    }

    return (
      <div
        className={cn(
          "flex w-full min-w-0 flex-col gap-1",
          tall
            ? "min-h-0 justify-start py-0.5"
            : "h-full min-h-0 justify-center",
        )}
      >
        {label ? (
          <p className="truncate text-[11px] font-medium text-muted-foreground">
            {label}
          </p>
        ) : null}
        <RecordValue
          ctx={ctx}
          entity={entity}
          record={record}
          field={field}
          className="font-medium"
        />
      </div>
    );
  }
  const isMultiline = field.type === "textarea";
  const parentField = getEntityListParentField(entity, field);
  const parentValue = parentField ? values[parentField.id] : undefined;
  const computedList =
    field.type === "list" && isEntityComputedListField(field);
  const listValue = computedList
    ? (getRecordFieldIds(ctx, entity, record, field)[0] ?? "")
    : (value ?? "");
  const listOptions = excludePaymentRegistryPaidStatusOptions(
    entity,
    field,
    getVisibleListOptions(field, parentValue, parentField, entities),
  );
  const listPresentation = resolveEntityListFieldPresentation(field, entities);
  const listDisabled =
    field.type === "list" &&
    parentField != null &&
    parseEntityListValueIds(parentValue).length === 0;
  const fieldLabel = label ? (
    <p className="truncate text-[11px] font-medium text-muted-foreground">
      {label}
    </p>
  ) : null;

  if (field.type === "relation") {
    const targetId = getEntityRelationTargetId(field);
    const target = targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
    const relationIds = parseEntityRelationIds(value);
    const relationLabel = resolveRelationRecordLabel(
      target,
      value,
      entities,
      ctx,
    );
    const empty = !relationLabel || relationIds.length === 0;

    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col justify-center gap-1">
        {fieldLabel}
        {empty || !targetId ? (
          <p className="w-full text-sm text-muted-foreground/70">—</p>
        ) : relationIds.length === 1 ? (
          <RecordLink
            entityId={targetId}
            recordId={relationIds[0]!}
            onNavigate={() => onOpenRelation?.(targetId, relationIds[0]!)}
            className="w-full truncate text-left text-sm font-medium text-primary underline-offset-2 hover:underline"
          >
            {relationLabel}
          </RecordLink>
        ) : (
          <div className="flex flex-wrap gap-x-2 gap-y-1">
            {relationIds.map((recordId) => {
              const itemLabel =
                resolveRelationRecordLabel(target, recordId, entities, ctx) ??
                "Без названия";
              return (
                <RecordLink
                  key={recordId}
                  entityId={targetId}
                  recordId={recordId}
                  onNavigate={() => onOpenRelation?.(targetId, recordId)}
                  className="truncate text-sm font-medium text-primary underline-offset-2 hover:underline"
                >
                  {itemLabel}
                </RecordLink>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (field.type === "file") {
    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col justify-center gap-1">
        {fieldLabel}
        <RecordFileValue value={value} className="w-full" />
      </div>
    );
  }

  if (field.type === "list") {
    if (listPresentation.listFixed || computedList || !onListChange) {
      return (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col justify-center gap-1">
          {fieldLabel}
          <ListValueDisplay
            options={listOptions}
            value={listValue}
            multiple={listPresentation.listMultiple}
            showColors={listPresentation.listUseColors}
            allowOther={field.listAllowOther && !listPresentation.listMultiple}
          />
        </div>
      );
    }

    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col justify-center gap-1">
        {fieldLabel}
        <ListSelect
          options={listOptions}
          value={listValue}
          allowEmpty={!field.required}
          allowOther={field.listAllowOther && !listPresentation.listMultiple}
          multiple={listPresentation.listMultiple}
          showColors={listPresentation.listUseColors}
          disabled={listDisabled}
          variant="plain"
          size="sm"
          aria-label={accessibleName}
          className="min-w-0"
          onChange={(next) => onListChange?.(field.id, next)}
        />
      </div>
    );
  }

  if (
    field.type === "phone" ||
    field.type === "email" ||
    field.type === "url"
  ) {
    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-col justify-center gap-1">
        {fieldLabel}
        <RecordContactValue
          type={field.type}
          value={value ?? ""}
          className="w-full"
        />
      </div>
    );
  }

  const display = isMultiline
    ? (value ?? "")
    : formatRecordFieldValue(ctx, entity, record, field);

  return (
    <RecordFieldCell label={label} value={display} multiline={isMultiline} />
  );
}

function EntityFieldGroupCard({
  ctx,
  record,
  name,
  fields,
  colSpan = ENTITY_FIELD_GROUP_COLUMNS,
  entity,
  entities = [],
  onListChange,
  onOpenRelation,
}: {
  ctx: EntityValueContext;
  record: EntityRecord;
  name: string;
  fields: EntityField[];
  colSpan?: number;
  entity: Entity;
  entities?: Entity[];
  onListChange?: (fieldId: string, optionId: string) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const showHeader =
    name !== PRIMARY_ENTITY_FIELD_GROUP &&
    !isEntityFieldGroupTitleHidden(name, entity.fieldGroups);
  const resolvedColSpan = Math.min(
    ENTITY_FIELD_GROUP_COLUMNS,
    Math.max(1, colSpan),
  );
  const soleField = fields.length === 1 ? fields[0] : null;
  const hideSoleFieldLabel =
    showHeader &&
    soleField != null &&
    getEntityFieldDisplayName(soleField).trim().toLocaleLowerCase("ru") ===
      name.trim().toLocaleLowerCase("ru");

  if (isEntityMetricsFieldGroup(name, entity.fieldGroups)) {
    return (
      <RecordFieldGroup
        title={showHeader ? name : undefined}
        metrics
        span={resolvedColSpan}
      >
        {fields.map((field) => (
          <RecordMetricTile
            key={field.id}
            ctx={ctx}
            entity={entity}
            record={record}
            field={field}
          />
        ))}
      </RecordFieldGroup>
    );
  }

  return (
    <RecordFieldGroup
      title={showHeader ? name : undefined}
      dense
      span={resolvedColSpan}
    >
      {fields.map((field) => (
        <div
          key={field.id}
          data-col-span={fieldColSpanOf(field.colSpan)}
          style={fieldGridItemStyle(field.colSpan, field.rowSpan)}
          className={cn(
            "min-w-0",
            field.type === "relationGroups" ? "min-h-0 self-start" : "min-h-0",
          )}
        >
          <RecordFieldDisplay
            ctx={ctx}
            record={record}
            field={field}
            value={record.values[field.id]}
            values={record.values}
            entity={entity}
            entities={entities}
            hideLabel={hideSoleFieldLabel && field.id === soleField?.id}
            onListChange={onListChange}
            onOpenRelation={onOpenRelation}
          />
        </div>
      ))}
    </RecordFieldGroup>
  );
}

function RecordTabFields({
  ctx,
  record,
  groups,
  entity,
  entities = [],
  onListChange,
  onOpenRelation,
  emptyLabel,
}: {
  ctx: EntityValueContext;
  record: EntityRecord;
  groups: Array<{ name: string; fields: EntityField[]; colSpan: number }>;
  entity: Entity;
  entities?: Entity[];
  onListChange?: (fieldId: string, optionId: string) => void;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  emptyLabel: string;
}) {
  const visibleGroups = groups.filter((group) => group.fields.length > 0);

  if (visibleGroups.length === 0) {
    if (!emptyLabel) return null;
    return (
      <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 items-stretch gap-4">
      {visibleGroups.map((group) => (
        <EntityFieldGroupCard
          key={group.name}
          ctx={ctx}
          record={record}
          name={group.name}
          fields={group.fields}
          colSpan={group.colSpan}
          entity={entity}
          entities={entities}
          onListChange={onListChange}
          onOpenRelation={onOpenRelation}
        />
      ))}
    </div>
  );
}

export function EntityRecordPage(props: EntityRecordPageProps) {
  const { record } = props;
  const entity = useEntityForRecord(props.entity.id, record) ?? props.entity;
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const role = useCurrentRole();
  const sessionUser = useSessionUser();
  const authUserId = sessionUser?.id ?? null;
  const currentUserRecordId = getCurrentUserRecordId();
  const access = useMemo(
    () =>
      Promise.all([
        canViewRecordForDataScope(role, entity, record, {
          entities,
          authUserId,
          currentUserRecordId,
          valueContext,
        }),
        canViewRecordForLegalEntitiesAllowingOwn(role, entity, record, {
          entities,
          authUserId,
          currentUserRecordId,
          valueContext,
        }),
      ]),
    [
      role,
      entity,
      record,
      entities,
      authUserId,
      currentUserRecordId,
      valueContext,
    ],
  );

  return (
    <AsyncValue promise={access}>
      {([canViewByScope, canViewByLegal]) => {
        if (!canViewByScope || !canViewByLegal) {
          return (
            <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-auto p-8">
              <p className="text-sm font-medium text-foreground">Нет доступа</p>
              <p className="max-w-md text-sm text-muted-foreground">
                {!canViewByLegal
                  ? "Запись связана с другим юрлицом и скрыта настройками вашей роли."
                  : "Запись скрыта областью доступа вашей роли (свои / отдел / фильтр)."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={props.onBack}
              >
                Назад
              </Button>
            </div>
          );
        }

        return <EntityRecordContent {...props} entity={entity} />;
      }}
    </AsyncValue>
  );
}

function EntityRecordContent({
  entity,
  record,
  serverValueContext,
  onBack,
  onDeleted,
  onOpenRelation,
}: EntityRecordPageProps) {
  const location = useAppLocation();
  const { replace } = useAppNavigate();
  const { entities } = useEntityConfig();
  // BF-12: с серверным контекстом карточка не читает стор — запись, её
  // related-записи и labels приходят из `er_record_get`.
  const localValueContext = useDisplayValueContext(entity);
  const valueContext = serverValueContext ?? localValueContext;
  const { requestListChange, dialog: listChangeDialog } = useRecordListChange();
  const ensureRelationIds = useMemo(
    () =>
      collectRelationLabelRefs(entity, [record], entities).flatMap(
        ({ ids }) => ids,
      ),
    [entities, entity, record],
  );
  useEnsureRecordsByIds(serverValueContext ? [] : ensureRelationIds);
  useEnsureAutomationTimeHours(entity, [record.id]);
  useEnsureTkpFinanceIndicators(entity, record);
  useEnsureLeadTkpDepartments(entity, record);
  const pendingTasksResult = useAsyncValue(
    () =>
      fetchAutomationTasks({
        recordId: record.id,
        status: ["pending", "returned"],
      }).catch(() => [] as AutomationTask[]),
    [record.id],
  );
  const pendingTasks =
    pendingTasksResult.status === "ready" ? pendingTasksResult.value : [];
  const timers = useRecordTimers(entity);
  const hasTimeSessionsTab = entity.tabs.some((tab) =>
    isEntityTimeSessionsTab(tab),
  );
  const canUpdate = useCanEntity(entity.id, "update");
  const canInvite = useCanInviteUsers();
  const role = useCurrentRole();
  const sessionUser = useSessionUser();
  const authUserId = sessionUser?.id ?? null;
  const currentUserRecordId = getCurrentUserRecordId();
  const mayEditAsSetter = viewerMayEditProjectTaskRecord(entity, record, {
    authUserId,
    currentUserRecordId,
    isAdmin: isAdminRole(role),
  });
  const isUsersEntity = entity.systemKey === SYSTEM_ENTITY_KEY_USERS;
  const allowAccountPasswordReset = isUsersEntity && canInvite;
  const hasEditableFields = entity.fields.some((field) =>
    canField(role, entity.id, field.id, "edit"),
  );
  /** Host «Расчёты отделов» — edit only via lines / inline срок, never card dialog. */
  const recordFrozen = isRecordFrozen(entity, record);
  const leadStageViewOnly = useLeadStageViewOnly(entity, record);
  const recordViewOnly = recordFrozen || leadStageViewOnly;
  const canEditRecord =
    canUpdate &&
    !isDeptCalculationsEntity(entity) &&
    mayEditAsSetter &&
    (hasEditableFields || allowAccountPasswordReset) &&
    !recordViewOnly;
  const canDeleteByRole = useCanEntity(entity.id, "delete");
  /** «Задачи»: the author deletes own task / subtask without the role's right. */
  const isTaskAuthor =
    isViewerProjectTaskSetter(entity, record, {
      authUserId,
      currentUserRecordId,
    }) === true;
  const canDelete =
    !recordViewOnly && (isTaskAuthor || (canDeleteByRole && mayEditAsSetter));
  const canCreate = useCanEntity(entity.id, "create");
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [receiptDraft, setReceiptDraft] = useState<ReceiptDraft | null>(null);
  const locationTabId =
    location.type === "record" &&
    location.entityId === entity.id &&
    location.recordId === record.id
      ? location.tabId
      : undefined;
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const headerField = useMemo(() => {
    const field =
      resolveTaskMeetingHeaderField(entity) ?? getEntityHeaderField(entity);
    if (!field || !isEntityFieldVisibleOnRecord(field)) return null;
    if (!canField(role, entity.id, field.id, "view")) return null;
    if (
      !isEntityFieldVisibleByConditions(valueContext, entity, record, field)
    ) {
      return null;
    }
    return field;
  }, [entity, role, valueContext, record]);
  const pinnedFieldIds = useMemo(() => {
    const ids = new Set<string>();
    if (headerField) ids.add(headerField.id);
    return ids;
  }, [headerField]);
  const deniedFieldTabIds = useMemo(() => {
    const denied = new Set<string>();
    for (const tab of entity.tabs) {
      if (!isRoleConfigurableTab(tab)) continue;
      if (!canTab(role, entity.id, tab.id, "view")) denied.add(tab.id);
    }
    return denied;
  }, [entity.id, entity.tabs, role]);
  const conditionHiddenTabIds = useMemo(() => {
    const hidden = new Set<string>();
    for (const tab of entity.tabs) {
      if (!isEntityTabVisibleByConditions(valueContext, entity, record, tab)) {
        hidden.add(tab.id);
      }
    }
    return hidden;
  }, [entity, record, valueContext]);
  const allLayoutFields = useMemo(
    () =>
      entity.fields.filter(
        (field) =>
          !isEntityNameField(field) &&
          !pinnedFieldIds.has(field.id) &&
          isEntityFieldVisibleOnRecord(field) &&
          canField(role, entity.id, field.id, "view") &&
          !deniedFieldTabIds.has(getEntityFieldTabId(field)) &&
          !conditionHiddenTabIds.has(getEntityFieldTabId(field)) &&
          isEntityFieldVisibleByConditions(valueContext, entity, record, field),
      ),
    [
      conditionHiddenTabIds,
      deniedFieldTabIds,
      entity,
      pinnedFieldIds,
      role,
      valueContext,
      record,
    ],
  );
  const primaryGroups = useMemo(
    () => resolvePrimaryEntityFieldGroups(allLayoutFields, entity.fieldGroups),
    [allLayoutFields, entity.fieldGroups],
  );
  // Fields from tabs with showOnRecord=false (e.g. hidden «Обзор») stay on the
  // card above the tab bar — hiding the chip must not drop the layout.
  const hiddenTabGroups = useMemo(
    () =>
      resolveHiddenTabFieldGroups(
        allLayoutFields,
        entity.tabs,
        entity.fieldGroups,
      ),
    [allLayoutFields, entity.fieldGroups, entity.tabs],
  );
  const userPrimaryFields = useMemo(() => {
    if (!isUsersEntity) return [];
    return (
      primaryGroups.find((group) => group.name === PRIMARY_ENTITY_FIELD_GROUP)
        ?.fields ?? []
    );
  }, [isUsersEntity, primaryGroups]);
  const otherPrimaryGroups = useMemo(() => {
    if (!isUsersEntity) return primaryGroups;
    return primaryGroups.filter(
      (group) => group.name !== PRIMARY_ENTITY_FIELD_GROUP,
    );
  }, [isUsersEntity, primaryGroups]);
  const tkpCostVisibility = useMemo(
    () => resolveTkpReviewCostVisibility(role, entity.id),
    [entity.id, role],
  );
  const projectGanttVisibility = useMemo(
    () => resolveProjectGanttVisibility(role, entity.id),
    [entity.id, role],
  );
  const dealCardVisibility = useMemo(
    () => resolveDealCardVisibility(role, entity.id),
    [entity.id, role],
  );
  const isDealRecord = isDealsEntity(entity);
  const visibleTabs = useMemo(() => {
    const withTkp = withTkpPriceHardcodeTab(entity.tabs, entity, entities, {
      showCommercialPricing: tkpCostVisibility.showCommercialPricing,
      recordValues: record.values,
    });
    const withGantt = projectGanttVisibility.showGanttTab
      ? withProjectGanttHardcodeTab(withTkp, entity)
      : withTkp;
    const withDeal = withDealCardHardcodeTabs(
      withGantt,
      entity,
      entities,
      dealCardVisibility.showFinance,
    );
    const withStagePayments = withStagePaymentsHardcodeTab(withDeal, entity);
    const withRegistryActions = withPaymentRegistryActionsHardcodeTab(
      withStagePayments,
      entity,
    );
    const withRelatedLeads = withRelatedLeadsHardcodeTab(
      withRegistryActions,
      entity,
      record.values,
      findLeadParentField(entity)?.id ?? null,
    );
    const withRecalcHistory = withTkpRecalcHistoryHardcodeTab(
      withRelatedLeads,
      entity,
    );
    // «Только график» — только на сущности «Проекты». На «Разбор ТКП» иначе
    // схлопываются все вкладки (в т.ч. «Расчёты отделов») у рук. отделов.
    const scoped =
      projectGanttVisibility.ganttReviewOnly && isProjectsEntity(entity)
        ? withRecalcHistory.filter((tab) => isProjectGanttHardcodeTab(tab))
        : withRecalcHistory;
    return scoped.filter((tab) => {
      if (!isEntityTabVisibleOnRecord(tab)) return false;
      if (!isEntityTabVisibleByConditions(valueContext, entity, record, tab)) {
        return false;
      }
      if (!isTaskMeetingTabVisibleOnRecord(entity, record, tab)) return false;
      if (
        isEntityTabWithLinkedEntity(tab) &&
        tab.linkedEntityId &&
        !canEntity(role, tab.linkedEntityId, "read")
      ) {
        return false;
      }
      // Hardcode «График» is gated only by resolveProjectGanttVisibility
      // (explicitTabView / role-name defaults). A second canTab() pass would
      // hide it for roles whose tabs matrix was saved before this tab existed
      // (missing key ⇒ canTab deny), contradicting explicitTabView(null) = keep default.
      if (isProjectGanttHardcodeTab(tab)) return true;
      // The tab is not in the saved role matrix yet.
      if (isPaymentRegistryActionsHardcodeTab(tab)) return true;
      if (isRelatedLeadsHardcodeTab(tab)) return true;
      if (!isRoleConfigurableTab(tab)) return true;
      return canTab(role, entity.id, tab.id, "view");
    });
  }, [
    dealCardVisibility.showFinance,
    entities,
    entity,
    projectGanttVisibility.ganttReviewOnly,
    projectGanttVisibility.showGanttTab,
    record,
    role,
    tkpCostVisibility.showCommercialPricing,
    valueContext,
  ]);
  const hasOverview = visibleTabs.some(
    (tab) => tab.id === ENTITY_OVERVIEW_TAB_ID,
  );
  const overviewPanels = hasOverview
    ? visibleTabs.filter((tab) => tab.showInOverview)
    : [];
  const entityTabs = hasOverview
    ? visibleTabs.filter((tab) => !tab.showInOverview)
    : visibleTabs;
  const resolvedActiveTabId =
    entityTabs.find((tab) => tab.id === locationTabId)?.id ??
    entityTabs[0]?.id ??
    ENTITY_OVERVIEW_TAB_ID;
  function setActiveTabId(tabId: string) {
    // In-page tabs must replace history so Back leaves the record immediately.
    replace(recordLocation(entity.id, record.id, tabId));
  }

  const rawName = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  const pageTitle = getEntityRecordTitle(
    valueContext,
    entity,
    record,
    "",
  ).trim();
  const title =
    !pageTitle ||
    pageTitle === "—" ||
    pageTitle === record.id ||
    rawName === record.id
      ? "Без названия"
      : pageTitle;
  const titleOpenTarget =
    onOpenRelation && title !== "Без названия"
      ? resolveRecordTitleOpenTarget(
          entity,
          record,
          entities,
          title,
          valueContext,
        )
      : null;

  async function handleDelete() {
    try {
      await removeEntityRecord(entity.id, record.id);
    } catch {
      // Persist error already surfaced via entity store status.
      return;
    }
    (onDeleted ?? onBack)();
  }

  async function handleDuplicate() {
    try {
      const copy = await addEntityRecord(
        entity.id,
        getEntityRecordCopyValues(entity, record),
      );
      onOpenRelation?.(entity.id, copy.id);
    } catch {
      // Persist error already surfaced via entity store status.
    }
  }

  function handleListChange(fieldId: string, optionId: string) {
    if (!canEditRecord) return;
    if (!canField(role, entity.id, fieldId, "edit")) return;
    const field = entity.fields.find((item) => item.id === fieldId);
    if (!field) return;
    const nextValues = { ...record.values, [fieldId]: optionId };
    if (isMeetingRecord(entity)) {
      const reason = taskMeetingSaveBlockReason(entity, nextValues);
      if (reason) {
        toast.error(reason);
        return;
      }
    }
    void requestListChange(entity, record, field, optionId);
  }

  const entityLabel =
    entity.name.trim() || entity.namePlural.trim() || undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-8">
      <RecordToolbar
        onBack={onBack}
        entityLabel={entityLabel}
        title={isUsersEntity ? undefined : title}
        titleOpenTarget={titleOpenTarget}
        onTitleOpen={
          titleOpenTarget && onOpenRelation
            ? () =>
                onOpenRelation(
                  titleOpenTarget.entityId,
                  titleOpenTarget.recordId,
                )
            : undefined
        }
        actions={
          hasTimeSessionsTab ? null : (
            <RecordTimer entity={entity} record={record} timers={timers} />
          )
        }
        extra={
          headerField ? (
            <RecordHeaderField
              ctx={valueContext}
              record={record}
              field={headerField}
              value={record.values[headerField.id]}
              values={record.values}
              entity={entity}
              entities={entities}
              pendingTasks={pendingTasks}
              onListChange={
                canEditRecord &&
                canField(role, entity.id, headerField.id, "edit")
                  ? handleListChange
                  : undefined
              }
              onOpenRelation={onOpenRelation}
            />
          ) : null
        }
        iconActions={
          <CreateRecordChatButton
            entity={entity}
            record={record}
            valueContext={valueContext}
          />
        }
        onEdit={canEditRecord ? () => setEditOpen(true) : undefined}
        onDelete={canDelete ? () => setDeleteOpen(true) : undefined}
        onDuplicate={
          isUsersEntity || !canCreate || recordViewOnly
            ? undefined
            : handleDuplicate
        }
        editLabel="Редактировать запись"
        deleteLabel="Удалить запись"
      />

      {entity.name === "Заявка на оплату" ? (
        <div className="mt-4">
          <PaymentRequestFillButton
            requestId={record.id}
            entityId={entity.id}
            paymentRequestEntityId={entity.id}
            visible={isEmployeePaymentRequest(entity, record)}
          />
        </div>
      ) : null}

      <RelatedLeadParentBanner
        entity={entity}
        record={record}
        onOpenRelation={onOpenRelation}
      />
      <TkpRecalcFrozenBanner entity={entity} record={record} />
      <CompletedLeadBanner visible={leadStageViewOnly} />
      <TkpRecalcProtocolChanges
        entity={entity}
        record={record}
        entities={entities}
      />

      {isUsersEntity ? (
        <div className="mt-5 shrink-0">
          <UserPrimaryProfileCard
            name={title}
            fields={userPrimaryFields}
            values={record.values}
            entity={entity}
            entities={entities}
            onEdit={canEditRecord ? () => setEditOpen(true) : undefined}
            onOpenRelation={onOpenRelation}
          />
        </div>
      ) : null}

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto pb-2">
        <div className="flex flex-col gap-4">
          {(
            isUsersEntity
              ? otherPrimaryGroups.some((group) => group.fields.length > 0)
              : primaryGroups.some((group) => group.fields.length > 0)
          ) ? (
            <RecordTabFields
              ctx={valueContext}
              record={record}
              groups={isUsersEntity ? otherPrimaryGroups : primaryGroups}
              entity={entity}
              entities={entities}
              onListChange={canEditRecord ? handleListChange : undefined}
              onOpenRelation={onOpenRelation}
              emptyLabel=""
            />
          ) : null}

          {hiddenTabGroups.length > 0 ? (
            <RecordTabFields
              ctx={valueContext}
              record={record}
              groups={hiddenTabGroups}
              entity={entity}
              entities={entities}
              onListChange={canEditRecord ? handleListChange : undefined}
              onOpenRelation={onOpenRelation}
              emptyLabel=""
            />
          ) : null}

          {isDealRecord ? (
            <DealFinanceSummary entity={entity} record={record} />
          ) : null}

          <Tabs
            value={resolvedActiveTabId}
            onValueChange={(tabId) => {
              setActiveTabId(tabId);
            }}
            className="gap-4"
          >
            {entityTabs.length > 0 ? (
              <div className="w-full min-w-0 shrink-0 rounded-lg bg-muted">
                <div className="overflow-x-auto overscroll-x-contain p-[3px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  <TabsList className="!h-8 w-max min-w-max max-w-none justify-start gap-0.5 bg-transparent p-0">
                    {entityTabs.map((tab) => (
                      <TabsTrigger
                        key={tab.id}
                        value={tab.id}
                        className="flex-none px-3"
                      >
                        {tab.name}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
              </div>
            ) : null}

            {entityTabs.map((tab) => {
              const dealSection = getDealCardSection(tab);
              if (dealSection) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <DealCardHardcodeSlot
                      entity={entity}
                      record={record}
                      section={dealSection}
                      onOpenRelation={onOpenRelation}
                      onCreateReceipt={setReceiptDraft}
                    />
                  </TabsContent>
                );
              }

              if (isTkpPriceHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <TkpReviewHardcodeSlot
                      entity={entity}
                      record={record}
                      readOnly={!canUpdate || recordViewOnly}
                      sections={["commercial"]}
                      forceShowCommercialPricing
                    />
                  </TabsContent>
                );
              }

              if (isProjectGanttHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <ProjectGanttHardcodeSlot
                      entity={entity}
                      record={record}
                      readOnly={!canUpdate}
                      onOpenRelation={onOpenRelation}
                    />
                  </TabsContent>
                );
              }

              if (isRelatedLeadsHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RelatedLeadsTab
                      entity={entity}
                      record={record}
                      entities={entities}
                      onOpenRelation={onOpenRelation}
                    />
                  </TabsContent>
                );
              }

              if (isTkpRecalcHistoryHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <TkpRecalcHistoryTab
                      entity={entity}
                      record={record}
                      entities={entities}
                      onOpenRelation={onOpenRelation}
                    />
                  </TabsContent>
                );
              }

              if (isPaymentRegistryActionsHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <PaymentRegistryActionsSlot
                      entity={entity}
                      record={record}
                      readOnly={!canUpdate}
                    />
                  </TabsContent>
                );
              }

              if (isStagePaymentsHardcodeTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <StagePaymentsHardcodeSlot
                      entity={entity}
                      record={record}
                      onOpenRelation={onOpenRelation}
                      onCreateReceipt={setReceiptDraft}
                      renderDdsList={({
                        dds,
                        tab: ddsTab,
                        receiptIds,
                        createPresetValues,
                        createPresetPlanLinks,
                      }) => (
                        <RecordEntityTabPanel
                          tab={ddsTab}
                          linkedEntity={dds}
                          parentEntityId={entity.id}
                          parentRecordId={record.id}
                          entities={entities}
                          onOpenRelation={onOpenRelation}
                          readOnly={!canUpdate}
                          extraRecordIds={receiptIds}
                          createPresetValues={createPresetValues}
                          createPresetPlanLinks={createPresetPlanLinks}
                          emptyHint="Добавьте поступление ДДС — оно попадёт в план этого этапа."
                        />
                      )}
                    />
                  </TabsContent>
                );
              }

              if (isEntityAutomationTasksTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordAutomationTasksPanel
                      entityId={entity.id}
                      recordId={record.id}
                    />
                  </TabsContent>
                );
              }

              if (isEntityMirrorTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordMirrorTabPanel
                      hostEntity={entity}
                      hostRecord={record}
                      tab={tab}
                      onOpenRelation={onOpenRelation}
                    />
                  </TabsContent>
                );
              }

              if (isUsersPayrollTab(entity, tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <EmployeePayrollPanel employeeId={record.id} />
                  </TabsContent>
                );
              }

              if (isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId) {
                const linkedEntity =
                  entities.find((item) => item.id === tab.linkedEntityId) ??
                  null;
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    {isDealRecord ? (
                      <DealLinkedTabExtras
                        entity={entity}
                        record={record}
                        tab={tab}
                        onOpenRelation={onOpenRelation}
                        onCreateReceipt={setReceiptDraft}
                      />
                    ) : null}
                    {linkedEntity ? (
                      <RecordEntityTabPanel
                        tab={tab}
                        linkedEntity={linkedEntity}
                        parentEntityId={entity.id}
                        parentRecordId={record.id}
                        entities={entities}
                        onOpenRelation={onOpenRelation}
                        readOnly={recordViewOnly}
                      />
                    ) : (
                      <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
                        Связанная сущность не найдена.
                      </div>
                    )}
                  </TabsContent>
                );
              }

              if (isEntityRecordsTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordNotesTabPanel
                      entity={entity}
                      record={record}
                      tab={tab}
                      readOnly={recordViewOnly}
                    />
                  </TabsContent>
                );
              }

              if (isEntityChecklistTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordChecklistTabPanel
                      entity={entity}
                      record={record}
                      tab={tab}
                      readOnly={
                        recordViewOnly ||
                        !canTab(role, entity.id, tab.id, "edit")
                      }
                    />
                  </TabsContent>
                );
              }

              if (isEntityFilesTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordFilesTabPanel
                      entity={entity}
                      record={record}
                      tab={tab}
                      readOnly={
                        recordViewOnly ||
                        !canTab(role, entity.id, tab.id, "edit")
                      }
                    />
                  </TabsContent>
                );
              }

              if (isEntityHistoryTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordHistoryTabPanel
                      entity={entity}
                      record={record}
                      tab={tab}
                    />
                  </TabsContent>
                );
              }

              if (isEntityTimeSessionsTab(tab)) {
                return (
                  <TabsContent key={tab.id} value={tab.id} className="mt-0">
                    <RecordTimeSessionsTabPanel
                      entity={entity}
                      record={record}
                      tab={tab}
                    />
                  </TabsContent>
                );
              }

              const tabFields = allLayoutFields.filter((field) => {
                const name = getEntityFieldGroupName(field.group);
                return (
                  getEntityFieldTabId(field) === tab.id &&
                  name !== PRIMARY_ENTITY_FIELD_GROUP &&
                  getEntityFieldGroupArea(name, entity.fieldGroups) !==
                    "primary"
                );
              });
              const groups = groupEntityFields(
                tabFields,
                filterEntityFieldGroupsForTab(
                  entity.fieldGroups,
                  tab.id,
                  tabFields,
                ),
              );
              return (
                <TabsContent key={tab.id} value={tab.id} className="mt-0">
                  <RecordTabFields
                    ctx={valueContext}
                    record={record}
                    groups={groups}
                    entity={entity}
                    entities={entities}
                    onListChange={canEditRecord ? handleListChange : undefined}
                    onOpenRelation={onOpenRelation}
                    emptyLabel={
                      tab.id === ENTITY_OVERVIEW_TAB_ID && overviewPanels.length
                        ? ""
                        : "Дополнительных полей пока нет."
                    }
                  />
                  {tab.id === ENTITY_OVERVIEW_TAB_ID &&
                    overviewPanels.map((panel) => {
                      const linked = entities.find(
                        (item) => item.id === panel.linkedEntityId,
                      );
                      if (!linked || !canEntity(role, linked.id, "read"))
                        return null;
                      return (
                        <div key={panel.id} className="mt-4">
                          <RecordEntityTabPanel
                            tab={panel}
                            linkedEntity={linked}
                            parentEntityId={entity.id}
                            parentRecordId={record.id}
                            entities={entities}
                            onOpenRelation={onOpenRelation}
                            readOnly={
                              recordViewOnly ||
                              !canEditRecord ||
                              !canTab(role, entity.id, panel.id, "edit")
                            }
                          />
                        </div>
                      );
                    })}
                </TabsContent>
              );
            })}
          </Tabs>
          <RecordCreatedAtMeta entity={entity} createdAt={record.createdAt} />
        </div>
      </div>

      <EntityRecordDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        entity={entity}
        record={record}
        allowAccountPasswordReset={allowAccountPasswordReset}
        onOpenRelation={onOpenRelation}
        onSubmit={
          isUsersEntity
            ? async (values, meta) => {
                await updateEntityRecord(entity.id, record.id, values);
                const password = meta.password?.trim() ?? "";
                if (allowAccountPasswordReset && password.length >= 6) {
                  await setSystemUserPassword(record.id, password);
                }
              }
            : undefined
        }
      />

      {receiptDraft ? (
        <EntityRecordDialog
          open
          entity={receiptDraft.entity}
          presetValues={receiptDraft.values}
          presetPlanLinks={receiptDraft.links}
          titleOverride="Оформить поступление"
          onOpenRelation={onOpenRelation}
          onOpenChange={(open) => {
            if (!open) setReceiptDraft(null);
          }}
        />
      ) : null}

      <RecordDeleteConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        entityId={entity.id}
        recordIds={[record.id]}
        record={record}
        title="Удалить запись?"
        description={`Вы уверены, что хотите удалить «${title}»? Это действие нельзя отменить.`}
        confirmLabel="Удалить"
        onConfirm={handleDelete}
      />

      {listChangeDialog}
      {hasTimeSessionsTab ? null : timers.dialog}
    </div>
  );
}
