/**
 * Hardcoded «Расчёты отделов» table — same UX as ipk-new ReviewDepartmentsSection:
 * stage group → department summary row → expand «Работы отдела» + nested lines.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  isEmptyRichText,
  serializeRichTextValue,
} from "@/shared/lib/rich-text";
import { RichTextContent } from "@/shared/ui/rich-text-content";
import { RichTextEditor } from "@/shared/ui/rich-text-editor";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { cn } from "@/shared/lib/cn";
import {
  acquireTaskFormWriteScope,
  addEntityRecord,
  applyTkpGipDepartmentUsers,
  collectDeptCalculationRecordsForParent,
  filterDeptCalculationRowsToSelectedGipStages,
  formatEntityDecimalTotal,
  formatRecordFieldValue,
  getEntityConfig,
  getEntityFieldDisplayName,
  getEntityRecordById,
  getRecordFieldNumber,
  getEntityListOption,
  parseEntityRelationIds,
  removeEntityRecord,
  resolveTkpHostStageOptionId,
  isTaskFormWriteActive,
  runAsTaskFormWrite,
  serializeEntityRelationIds,
  updateEntityRecord,
  useEntityConfig,
  type Entity,
  type EntityRecord,
  type EntityTableNestedTarget,
  type EntityValueContext,
} from "@/entities/entity";
import { notifyError } from "@/shared/lib/notify";
import {
  calculateDeptCalculationsBreakdown,
  formatDeptDeadlineDays,
  formatDeptHours,
  formatDeptMoney,
  getDeptNestedLines,
  resolveDeptLineCategoryLabel,
  resolveDeptLineCost,
  resolveDeptLineHoursOrSum,
  resolveDeptLineTaxStatusLabel,
  resolveDeptLineTitle,
} from "@/features/hardcode/dept-calculations/model/aggregation";
import {
  resolveDeptCalculationsHostFields,
  resolveDeptCalculationsSubtaskFields,
  type DeptCalculationsSubtaskFields,
} from "@/features/hardcode/dept-calculations/model/fields";
import { validateDeptCalcLineValues } from "@/features/hardcode/dept-calculations/lib/validate-dept-calc-line";
import { resolveDeptCalculationsNestedTarget } from "@/features/hardcode/dept-calculations/model/resolve-nested";
import {
  DEPT_CALC_STATUS_APPROVED,
  deptCalcStatusIs,
} from "@/features/hardcode/dept-calculations/model/status";
import {
  buildDeptCalculationStageGroups,
  resolveDeptCalculationDepartmentLabel,
  resolveDeptCalculationManagerName,
} from "@/features/hardcode/dept-calculations/model/stage-groups";
import {
  dedupeDeptCalculationSiblingPairs,
  ensureDeptCalculationGipRows,
  missingDeptCalculationGipStageIds,
  syncDeptCalculationCatalogManagers,
} from "@/features/hardcode/tkp-gip/fan-out-related-persist";
import {
  isAdminRole,
  useCanEntity,
  useCurrentRole,
  useDisplayValueContext,
} from "@/entities/access";
import {
  departmentReportedNoVolume,
  parseTkpNoVolumeIssues,
  type TkpNoVolumeIssue,
} from "@/features/hardcode/tkp-volumes/model/no-volume";
import { fetchScheduleSettings } from "@/features/hardcode/project-schedule";
import type {
  ScheduleDepartmentRef,
  ScheduleKitRef,
} from "@/features/hardcode/project-schedule/model/catalog";
import type { ScheduleTemplateSheet } from "@/features/hardcode/project-schedule/model/template-catalog";
import {
  departmentKitsHint,
  scheduleKitsForDepartment,
} from "@/features/hardcode/dept-calculations/model/department-kits";
import {
  deptCalcLinePreviewFieldIds,
  formatDeptCalcLineKits,
  prepareDeptCalcLineDialogEntity,
  selectedKitCodes,
} from "@/features/hardcode/dept-calculations/model/line-form";
import { EntityRecordDialog } from "./EntityRecordDialog";
import { RecordDeleteConfirmDialog } from "./RecordDeleteConfirmDialog";
import { AddDeptCalcDepartmentDialog } from "@/features/hardcode/dept-calculations/ui/AddDeptCalcDepartmentDialog";

const headClass =
  "h-9 border-b border-border/80 bg-muted/40 px-3 text-[11px] font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase";

const cellClass = "px-3 py-2.5 align-middle";

/** Stable loading fallback for the async manager-name map. */
const EMPTY_MANAGER_NAMES: ReadonlyMap<string, string | null> = new Map();
const EMPTY_KITS: readonly ScheduleKitRef[] = [];
const EMPTY_NO_VOLUME_ISSUES: readonly TkpNoVolumeIssue[] = [];
const EMPTY_SHEETS: readonly ScheduleTemplateSheet[] = [];
const EMPTY_DEPARTMENTS: readonly ScheduleDepartmentRef[] = [];

function normalizeStatusName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** Department rows waiting for GIP or already approved are not editable. */
function deptCalcStatusLocksEdit(statusName: string): boolean {
  const name = normalizeStatusName(statusName);
  if (!name || name === "—") return false;
  if (name.includes("на утверждении")) return true;
  return name === "утвержден" || name.startsWith("утвержден ");
}

function isDepartmentRelationName(name: string): boolean {
  const normalized = name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  return normalized === "отдел" || normalized.startsWith("отдел ");
}

/** Prefill line «Отдел» from the host calc row so template filter matches ТЗ. */
function departmentPresetForLine(
  host: Entity,
  hostRecord: EntityRecord,
  line: Entity,
): Record<string, string> {
  const hostField = host.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      isDepartmentRelationName(getEntityFieldDisplayName(field)),
  );
  const lineField = line.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      isDepartmentRelationName(getEntityFieldDisplayName(field)),
  );
  if (!hostField || !lineField) return {};
  const departmentId = parseEntityRelationIds(
    hostRecord.values[hostField.id],
  )[0];
  if (!departmentId) return {};
  return {
    [lineField.id]: serializeEntityRelationIds([departmentId]),
  };
}

type DeptCalculationsViewProps = {
  entity: Entity;
  records: EntityRecord[];
  /** Parent «Разбор ТКП» — hardcode: ГИП manager from lead. */
  leadParent?: { entity: Entity; record: EntityRecord } | null;
  /**
   * When set, only these records are editable (e.g. GIP row in the GIP
   * review task). Others show «Только просмотр».
   * Omit / null = every row is editable.
   */
  editableRecordIds?: ReadonlySet<string> | null;
  /**
   * TKP record tab with an open fill task: same write path as the
   * assignment form (ACL bypass + templates in the line dialog).
   */
  taskWriteParity?: boolean;
  /** TKP record tab: add a department to every selected stage. */
  canAddDepartment?: boolean;
  onDepartmentAdded?: () => void;
};

function StatusPill({
  label,
  color,
}: {
  label: string;
  /** Optional list-option color (dot + tinted chip). */
  color?: string | null;
}) {
  const text = label.trim();
  if (!text || text === "—") {
    return <span className="text-muted-foreground/50">—</span>;
  }
  const tint = color?.trim() || null;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 truncate rounded-md border px-2 py-0.5 text-[11px] font-medium",
        tint
          ? "border-black/5 text-foreground"
          : "border-border/70 bg-muted/35 text-foreground/80",
      )}
      style={tint ? { backgroundColor: `${tint}28` } : undefined}
      title={text}
    >
      {tint ? (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: tint }}
          aria-hidden
        />
      ) : null}
      <span className="truncate">{text}</span>
    </span>
  );
}

function ManagerCell({ name }: { name: string | null }) {
  if (!name) {
    return (
      <span className="text-[13px] text-muted-foreground/55">Не назначен</span>
    );
  }
  return (
    <span className="truncate text-[13px] text-foreground" title={name}>
      {name}
    </span>
  );
}

function MetricCell({
  children,
  muted = false,
}: {
  children: ReactNode;
  muted?: boolean;
}) {
  return (
    <span
      className={cn(
        "tabular-nums",
        muted ? "text-muted-foreground/55" : "text-foreground",
      )}
    >
      {children}
    </span>
  );
}

function StaticField({
  label,
  value,
  multiline = false,
}: {
  label: string;
  value: string;
  multiline?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border/80 bg-background px-3 py-2.5">
      <div className="mb-1 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </div>
      {multiline ? (
        value === "—" || isEmptyRichText(value) ? (
          <div className="text-sm font-medium text-muted-foreground">—</div>
        ) : (
          <RichTextContent value={value} className="font-medium" />
        )
      ) : (
        <div
          className="truncate text-sm font-medium text-foreground"
          title={value}
        >
          {value}
        </div>
      )}
    </div>
  );
}

export function DeptCalculationsView({
  entity,
  records,
  leadParent = null,
  editableRecordIds = null,
  taskWriteParity = false,
  canAddDepartment = false,
  onDepartmentAdded,
}: DeptCalculationsViewProps) {
  const { entities } = useEntityConfig();
  const valueContext = useDisplayValueContext(entity);
  const role = useCurrentRole();
  const admin = isAdminRole(role);
  const canDeleteHost = useCanEntity(entity.id, "delete");
  const kitsState = useAsyncValue(() => fetchScheduleSettings(), []);
  const scheduleReady = kitsState.status === "ready";
  const scheduleKits = scheduleReady ? kitsState.value.kits : EMPTY_KITS;
  const scheduleSheets = scheduleReady
    ? kitsState.value.templateSheets
    : EMPTY_SHEETS;
  const scheduleDepartments = scheduleReady
    ? kitsState.value.departments
    : EMPTY_DEPARTMENTS;
  // Match TaskWorkspace: hold task-write scope so line create/update and
  // «Шаблоны работ» (bypassCatalogAcl) behave like in the assignment.
  useEffect(() => {
    if (!taskWriteParity) return;
    return acquireTaskFormWriteScope();
  }, [taskWriteParity]);
  const hostFields = useMemo(
    () => resolveDeptCalculationsHostFields(entity),
    [entity],
  );
  const nested = useMemo(
    () => resolveDeptCalculationsNestedTarget(entity, entities),
    [entity, entities],
  );
  const canDeleteLine = useCanEntity(nested?.entity.id ?? entity.id, "delete");
  const lineFields = useMemo(
    () => (nested ? resolveDeptCalculationsSubtaskFields(nested.entity) : null),
    [nested],
  );
  const selectedGipRecords = useAsyncValue(async () => {
    if (!leadParent) return records;
    return filterDeptCalculationRowsToSelectedGipStages({
      entity,
      records,
      entities,
      parentEntity: leadParent.entity,
      parentRecord: leadParent.record,
    });
  }, [entity, entities, leadParent, records]);
  const visibleRecords =
    !leadParent || selectedGipRecords.status !== "ready"
      ? records
      : selectedGipRecords.value;
  const stageGroups = useMemo(
    () => buildDeptCalculationStageGroups(entity, visibleRecords, entities),
    [entity, visibleRecords, entities],
  );

  const recordIdsKey = useMemo(
    () =>
      records
        .map((record) => record.id)
        .sort()
        .join(","),
    [records],
  );
  const leadParentEntityId = leadParent?.entity.id ?? "";
  const leadParentRecordId = leadParent?.record.id ?? "";
  const noVolumeState = useAsyncValue(async () => {
    if (!leadParent) return EMPTY_NO_VOLUME_ISSUES;
    const live = await getEntityRecordById(
      leadParent.entity,
      leadParent.record.id,
    );
    return parseTkpNoVolumeIssues(live?.values ?? leadParent.record.values);
  }, [leadParent]);
  const noVolumeIssues =
    noVolumeState.status === "ready"
      ? noVolumeState.value
      : leadParent
        ? parseTkpNoVolumeIssues(leadParent.record.values)
        : EMPTY_NO_VOLUME_ISSUES;
  const leadParentStageKey = leadParent
    ? resolveTkpHostStageOptionId(leadParent.entity, leadParent.record.values)
    : "";
  const missingGipStages = useAsyncValue(async () => {
    if (!leadParent) return "";
    return (
      await missingDeptCalculationGipStageIds({
        entity,
        entities,
        parentEntity: leadParent.entity,
        parentRecord: leadParent.record,
        seedRecords: records,
      })
    ).join(",");
  }, [entity, entities, leadParent, records]);
  const missingGipStagesKey =
    missingGipStages.status === "ready" ? missingGipStages.value : "";

  // «Руководитель» per row resolves the lead «ГИП» asynchronously — precompute
  // a map so the render stays synchronous.
  const managerNames = useAsyncValue(async () => {
    const map = new Map<string, string | null>();
    await Promise.all(
      records.map(async (record) => {
        map.set(
          record.id,
          await resolveDeptCalculationManagerName(
            valueContext,
            entity,
            record,
            entities,
            leadParent,
          ),
        );
      }),
    );
    return map;
  }, [records, valueContext, entity, entities, leadParent]);
  const managerNameByRecordId =
    managerNames.status === "ready" ? managerNames.value : EMPTY_MANAGER_NAMES;
  const recordsRef = useRef(records);
  const attemptedMissingKeysRef = useRef(new Set<string>());
  const healInFlightRef = useRef(new Set<string>());

  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  // Soft-fill empty managers — skips rows that already have a value. Keyed on the
  // record *set* (`recordIdsKey`), not on `entities`/`records` identity: the write
  // (`updateEntityRecord`) churns the store snapshot, and async reads reflect it a
  // tick later, so re-running on identity churn would re-write in an endless loop.
  useEffect(() => {
    void syncDeptCalculationCatalogManagers({ entity, records, entities });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, recordIdsKey]);

  // Collapse race-created duplicate stage×department rows once per record set.
  useEffect(() => {
    if (!leadParentEntityId || !leadParentRecordId) return;
    let cancelled = false;
    void (async () => {
      const parentEntity =
        entities.find((item) => item.id === leadParentEntityId) ?? null;
      if (!parentEntity) return;
      const parentRecord = await getEntityRecordById(
        parentEntity,
        leadParentRecordId,
      );
      if (!parentRecord || cancelled) return;
      await dedupeDeptCalculationSiblingPairs({
        entity,
        records: recordsRef.current,
        parentEntity,
        parentRecord,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [entity, entities, leadParentEntityId, leadParentRecordId, recordIdsKey]);

  // Restore missing «ГИП» rows only for stages that selected «ГИП».
  // Retries only when the missing-set changes.
  // Selected departments sync from the host tree via task/host ensure (!gipOnly).
  useEffect(() => {
    if (!leadParentEntityId || !leadParentRecordId) return;
    if (!missingGipStagesKey) return;

    const healKey = `${entity.id}:${leadParentEntityId}:${leadParentRecordId}:${leadParentStageKey}:${missingGipStagesKey}`;
    if (
      attemptedMissingKeysRef.current.has(healKey) ||
      healInFlightRef.current.has(healKey)
    ) {
      return;
    }
    healInFlightRef.current.add(healKey);

    const parentEntity =
      entities.find((item) => item.id === leadParentEntityId) ?? null;
    if (!parentEntity) {
      healInFlightRef.current.delete(healKey);
      return;
    }

    let cancelled = false;
    void (async () => {
      const parentRecord = await getEntityRecordById(
        parentEntity,
        leadParentRecordId,
      );
      if (!parentRecord) {
        // Parent not in store yet — clear in-flight but keep retryable.
        healInFlightRef.current.delete(healKey);
        return;
      }
      try {
        if (cancelled) return;
        await ensureDeptCalculationGipRows({
          entity,
          records: recordsRef.current,
          entities,
          parentEntity,
          parentRecord,
          gipOnly: true,
        });
        if (cancelled) return;

        const liveEntity =
          getEntityConfig().entities.find((item) => item.id === entity.id) ??
          entity;
        const siblings = await collectDeptCalculationRecordsForParent(
          liveEntity,
          {
            entity: parentEntity,
            recordId: parentRecord.id,
          },
        );
        for (const record of siblings) {
          const next = await applyTkpGipDepartmentUsers({
            childEntity: entity,
            childValues: { ...record.values },
            entities,
            parentEntity,
            parentRecord,
            changedFieldId: null,
          });
          if (!next.applied || next.overriddenFieldIds.length === 0) continue;
          const patch: Record<string, string> = {};
          for (const fieldId of next.overriddenFieldIds) {
            const value = next.values[fieldId] ?? "";
            if ((record.values[fieldId] ?? "") === value) continue;
            patch[fieldId] = value;
          }
          if (Object.keys(patch).length === 0) continue;
          await updateEntityRecord(entity.id, record.id, {
            ...record.values,
            ...patch,
          });
        }
      } catch (error: unknown) {
        console.warn("[dept-calc] ensure GIP rows failed", error);
      } finally {
        healInFlightRef.current.delete(healKey);
        // Only lock this missing-set after a finished attempt — cleanup on
        // remount must not permanently skip a still-missing ГИП.
        if (!cancelled) {
          attemptedMissingKeysRef.current.add(healKey);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    entity,
    entities,
    leadParentEntityId,
    leadParentRecordId,
    leadParentStageKey,
    missingGipStagesKey,
  ]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deadlineDrafts, setDeadlineDrafts] = useState<Record<string, string>>(
    {},
  );
  const [descriptionDrafts, setDescriptionDrafts] = useState<
    Record<string, string>
  >({});
  const [lineDialog, setLineDialog] = useState<
    | { mode: "create"; hostId: string }
    | { mode: "edit"; hostId: string; record: EntityRecord }
    | null
  >(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: "host"; record: EntityRecord }
    | { kind: "line"; record: EntityRecord }
    | null
  >(null);
  const [addDepartmentOpen, setAddDepartmentOpen] = useState(false);

  const showFixed =
    Boolean(hostFields.fixedExpenses) || Boolean(lineFields?.sum);
  const columnCount = showFixed ? 9 : 8;

  async function saveDepartmentContext(record: EntityRecord) {
    if (!hostFields.deadline && !hostFields.description) return;
    // Patch only editable context fields — never resend the whole row
    // (rollups / lookups / formulas in a full snapshot can break a rewrite).
    const patch: Record<string, string> = {};
    if (hostFields.deadline) {
      patch[hostFields.deadline.id] =
        deadlineDrafts[record.id] ??
        record.values[hostFields.deadline.id] ??
        "";
    }
    if (hostFields.description) {
      patch[hostFields.description.id] = serializeRichTextValue(
        descriptionDrafts[record.id] ??
          record.values[hostFields.description.id] ??
          "",
      );
    }
    const persist = () => updateEntityRecord(entity.id, record.id, patch);
    if (taskWriteParity || isTaskFormWriteActive()) {
      await runAsTaskFormWrite(persist);
    } else {
      await persist();
    }
    // Drop drafts so the form reflects the saved record.
    setDeadlineDrafts((prev) => {
      if (!(record.id in prev)) return prev;
      const copy = { ...prev };
      delete copy[record.id];
      return copy;
    });
    setDescriptionDrafts((prev) => {
      if (!(record.id in prev)) return prev;
      const copy = { ...prev };
      delete copy[record.id];
      return copy;
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {canAddDepartment && leadParent ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            Выберите отдел и стадии, куда его добавить.
          </p>
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={() => setAddDepartmentOpen(true)}
          >
            <Plus className="size-3.5" />
            Добавить отдел
          </Button>
        </div>
      ) : null}
      <div className="min-w-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs">
        <Table
          className="table-fixed text-[13px]"
          containerClassName="overflow-visible"
        >
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              <TableHead className={cn(headClass, "w-[16%]")}>
                Руководитель
              </TableHead>
              <TableHead className={cn(headClass, "w-[22%]")}>Отдел</TableHead>
              <TableHead className={cn(headClass, "w-[8%] text-right")}>
                Подзадачи
              </TableHead>
              <TableHead className={cn(headClass, "w-[8%] text-right")}>
                Часы
              </TableHead>
              <TableHead className={cn(headClass, "w-[10%] text-right")}>
                Срок, раб. дни
              </TableHead>
              {showFixed ? (
                <TableHead className={cn(headClass, "w-[10%] text-right")}>
                  Фикс. расходы
                </TableHead>
              ) : null}
              <TableHead className={cn(headClass, "w-[10%] text-right")}>
                Итог
              </TableHead>
              <TableHead className={cn(headClass, "w-[10%]")}>Статус</TableHead>
              <TableHead className={cn(headClass, "w-[14%] text-right")}>
                Действия
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="[&_tr:last-child]:border-0">
            {stageGroups.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="px-3 py-10 text-center text-sm text-muted-foreground"
                >
                  Пока нет расчётов отделов
                </TableCell>
              </TableRow>
            ) : null}

            {stageGroups.map((group) => {
              let stageHours = 0;
              let stageTotal = 0;
              for (const record of group.records) {
                const breakdown = calculateDeptCalculationsBreakdown(
                  valueContext,
                  entity,
                  record,
                  entities,
                  nested,
                  hostFields,
                  lineFields,
                );
                stageHours += breakdown.hours;
                stageTotal += breakdown.total;
              }

              return (
                <StageBlock
                  key={group.id || "empty"}
                  groupLabel={group.label}
                  departmentCount={group.records.length}
                  stageHours={stageHours}
                  stageTotal={stageTotal}
                  columnCount={columnCount}
                >
                  {group.records.map((record) => {
                    const expanded = expandedId === record.id;
                    const statusName = hostFields.status
                      ? (getEntityListOption(
                          hostFields.status.listOptions,
                          record.values[hostFields.status.id],
                        )?.name ?? "")
                      : "";
                    const canEdit =
                      (editableRecordIds == null ||
                        editableRecordIds.has(record.id)) &&
                      (admin || !deptCalcStatusLocksEdit(statusName));
                    const breakdown = calculateDeptCalculationsBreakdown(
                      valueContext,
                      entity,
                      record,
                      entities,
                      nested,
                      hostFields,
                      lineFields,
                    );
                    const deptLabel = resolveDeptCalculationDepartmentLabel(
                      valueContext,
                      entity,
                      record,
                      entities,
                    );
                    const noVolume = departmentReportedNoVolume(
                      noVolumeIssues,
                      deptLabel,
                    );
                    const managerName =
                      managerNameByRecordId.get(record.id) ?? null;
                    const deadlineValue = hostFields.deadline
                      ? getRecordFieldNumber(
                          valueContext,
                          entity,
                          record,
                          hostFields.deadline,
                        )
                      : null;
                    const statusLabel = hostFields.status
                      ? formatRecordFieldValue(
                          valueContext,
                          entity,
                          record,
                          hostFields.status,
                        )
                      : "—";
                    const statusColor = hostFields.status
                      ? (getEntityListOption(
                          hostFields.status.listOptions,
                          record.values[hostFields.status.id],
                        )?.color ?? null)
                      : null;
                    const comment = hostFields.comment
                      ? (record.values[hostFields.comment.id] ?? "")
                      : "";
                    const savedDeadline = hostFields.deadline
                      ? (record.values[hostFields.deadline.id] ?? "").trim()
                      : "";
                    const savedDescription = hostFields.description
                      ? (record.values[hostFields.description.id] ?? "")
                      : "";
                    const deadlineInput =
                      deadlineDrafts[record.id] ??
                      (hostFields.deadline
                        ? (record.values[hostFields.deadline.id] ?? "")
                        : "");
                    const descriptionInput =
                      descriptionDrafts[record.id] ??
                      (hostFields.description
                        ? (record.values[hostFields.description.id] ?? "")
                        : "");
                    // Form open/close uses persisted values — drafts must not
                    // collapse the editor on first keystroke (looks like autosave).
                    // Description is optional: deadline alone means «saved».
                    const contextSaved = hostFields.deadline
                      ? savedDeadline.length > 0
                      : !hostFields.description ||
                        !isEmptyRichText(savedDescription);
                    const lines = getDeptNestedLines(
                      valueContext,
                      record,
                      nested,
                    );

                    return (
                      <DepartmentBlock
                        key={record.id}
                        expanded={expanded}
                        showFixed={showFixed}
                        columnCount={columnCount}
                        deptLabel={deptLabel}
                        noVolume={noVolume}
                        noVolumeAccepted={deptCalcStatusIs(
                          entity,
                          record,
                          DEPT_CALC_STATUS_APPROVED,
                        )}
                        managerName={managerName}
                        lineCount={breakdown.lineCount || lines.length}
                        hours={breakdown.hours}
                        deadline={deadlineValue}
                        fixedExpenses={breakdown.fixedExpenses}
                        total={breakdown.total}
                        statusLabel={statusLabel}
                        statusColor={statusColor}
                        canEdit={canEdit}
                        canDelete={canEdit && canDeleteHost}
                        canDeleteLine={
                          canEdit && Boolean(nested) && canDeleteLine
                        }
                        onToggle={() =>
                          setExpandedId(expanded ? null : record.id)
                        }
                        onAddLine={() => {
                          setExpandedId(record.id);
                          const deadlineOk =
                            !hostFields.deadline ||
                            deadlineInput.trim().length > 0;
                          if (!deadlineOk) return;
                          setLineDialog({ mode: "create", hostId: record.id });
                        }}
                        onDelete={() =>
                          setDeleteTarget({ kind: "host", record })
                        }
                        deadlineField={Boolean(hostFields.deadline)}
                        deadlineInput={deadlineInput}
                        contextSaved={contextSaved}
                        onDeadlineChange={(value) =>
                          setDeadlineDrafts((prev) => ({
                            ...prev,
                            [record.id]: value,
                          }))
                        }
                        descriptionField={Boolean(hostFields.description)}
                        descriptionInput={descriptionInput}
                        onDescriptionChange={(value) =>
                          setDescriptionDrafts((prev) => ({
                            ...prev,
                            [record.id]: value,
                          }))
                        }
                        onSaveContext={() => saveDepartmentContext(record)}
                        onCancelContext={() => {
                          setDeadlineDrafts((prev) => {
                            if (!(record.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[record.id];
                            return next;
                          });
                          setDescriptionDrafts((prev) => {
                            if (!(record.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[record.id];
                            return next;
                          });
                        }}
                        comment={comment}
                        laborCost={breakdown.laborCost}
                        lines={lines}
                        nested={nested}
                        lineFields={lineFields}
                        scheduleKits={scheduleKits}
                        valueContext={valueContext}
                        entities={entities}
                        onEditLine={(line) =>
                          setLineDialog({
                            mode: "edit",
                            hostId: record.id,
                            record: line,
                          })
                        }
                        onDeleteLine={(line) =>
                          setDeleteTarget({ kind: "line", record: line })
                        }
                      />
                    );
                  })}
                </StageBlock>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {nested && lineDialog ? (
        <EntityRecordDialog
          open
          onOpenChange={(open) => {
            if (!open) setLineDialog(null);
          }}
          entity={prepareDeptCalcLineDialogEntity(nested.entity, (() => {
            const hostRecord = records.find(
              (item) => item.id === lineDialog.hostId,
            );
            const departmentLabel = hostRecord
              ? resolveDeptCalculationDepartmentLabel(
                  valueContext,
                  entity,
                  hostRecord,
                  entities,
                )
              : "";
            const scope = scheduleKitsForDepartment({
              departmentLabel,
              sheets: scheduleSheets,
              departments: scheduleDepartments,
              kits: scheduleKits,
            });
            const allowed = new Set(scope.kits.map((kit) => kit.code));
            return {
              kits: scope.kits,
              selectedCodes:
                lineDialog.mode === "edit"
                  ? selectedKitCodes(
                      nested.entity,
                      lineDialog.record.values,
                    ).filter((code) => allowed.has(code))
                  : [],
              kitsRequired: !scheduleReady || scope.kits.length > 0,
              kitsHint: departmentKitsHint({
                departmentLabel,
                scope,
                ready: scheduleReady,
              }),
            };
          })())}
          previewComputedFieldIds={deptCalcLinePreviewFieldIds(nested.entity)}
          record={lineDialog.mode === "edit" ? lineDialog.record : null}
          entities={entities}
          softFillParent={(() => {
            const hostRecord = records.find(
              (item) => item.id === lineDialog.hostId,
            );
            return hostRecord ? { entity, record: hostRecord } : null;
          })()}
          presetValues={{
            [nested.parentLinkFieldId]: serializeEntityRelationIds([
              lineDialog.hostId,
            ]),
            ...(() => {
              const hostRecord = records.find(
                (item) => item.id === lineDialog.hostId,
              );
              return hostRecord
                ? departmentPresetForLine(entity, hostRecord, nested.entity)
                : {};
            })(),
          }}
          hiddenFieldIds={(() => {
            // «Отдел» is prefilled from the host calc row for template filter —
            // never show it in the line form (ТЗ: department comes from the row).
            const deptField = nested.entity.fields.find(
              (field) =>
                (field.type === "relation" || field.type === "belonging") &&
                isDepartmentRelationName(getEntityFieldDisplayName(field)),
            );
            return new Set(
              [nested.parentLinkFieldId, deptField?.id].filter(
                (id): id is string => Boolean(id),
              ),
            );
          })()}
          bypassCatalogAcl={isTaskFormWriteActive()}
          titleOverride={
            lineDialog.mode === "create"
              ? `Новая ${nested.entity.name.trim().toLowerCase() || "подзадача"}`
              : undefined
          }
          submitLabel="Сохранить"
          onSubmit={async (values, meta) => {
            const nextValues = {
              ...values,
              [nested.parentLinkFieldId]: serializeEntityRelationIds([
                lineDialog.hostId,
              ]),
            };
            const lineFieldsForSave = resolveDeptCalculationsSubtaskFields(
              nested.entity,
            );
            const hostRecord = records.find(
              (item) => item.id === lineDialog.hostId,
            );
            const departmentLabel = hostRecord
              ? resolveDeptCalculationDepartmentLabel(
                  valueContext,
                  entity,
                  hostRecord,
                  entities,
                )
              : "";
            const scope = scheduleKitsForDepartment({
              departmentLabel,
              sheets: scheduleSheets,
              departments: scheduleDepartments,
              kits: scheduleKits,
            });
            const lineError = validateDeptCalcLineValues({
              fields: lineFieldsForSave,
              values: nextValues,
              entities,
              departmentKits: {
                ready: scheduleReady,
                matched: scope.matched,
                departmentLabel,
                allowedCodes: scope.kits.map((kit) => kit.code),
              },
            });
            if (lineError) throw new Error(lineError);
            if (lineDialog.mode === "create") {
              await addEntityRecord(nested.entity.id, nextValues, {
                id: meta.recordId,
              });
            } else {
              await updateEntityRecord(
                nested.entity.id,
                lineDialog.record.id,
                nextValues,
              );
            }
            setLineDialog(null);
          }}
        />
      ) : null}

      {canAddDepartment && leadParent ? (
        <AddDeptCalcDepartmentDialog
          open={addDepartmentOpen}
          onOpenChange={setAddDepartmentOpen}
          deptEntity={entity}
          parentEntity={leadParent.entity}
          parentRecord={leadParent.record}
          entities={entities}
          onAdded={onDepartmentAdded}
        />
      ) : null}

      <RecordDeleteConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        entityId={
          deleteTarget?.kind === "host"
            ? entity.id
            : (nested?.entity.id ?? null)
        }
        recordIds={deleteTarget ? [deleteTarget.record.id] : []}
        title="Удалить запись?"
        description={
          deleteTarget?.kind === "host"
            ? "Отдел и связанные подзадачи будут удалены из списка. Это действие нельзя отменить."
            : "Подзадача будет удалена. Это действие нельзя отменить."
        }
        onConfirm={async () => {
          if (!deleteTarget) return;
          if (deleteTarget.kind === "host") {
            if (!canDeleteHost) return;
            await removeEntityRecord(entity.id, deleteTarget.record.id);
            if (expandedId === deleteTarget.record.id) setExpandedId(null);
          } else if (nested) {
            if (!canDeleteLine) return;
            await removeEntityRecord(nested.entity.id, deleteTarget.record.id);
          }
          setDeleteTarget(null);
        }}
      />
    </div>
  );
}

function StageBlock({
  groupLabel,
  departmentCount,
  stageHours,
  stageTotal,
  columnCount,
  children,
}: {
  groupLabel: string;
  departmentCount: number;
  stageHours: number;
  stageTotal: number;
  columnCount: number;
  children: ReactNode;
}) {
  return (
    <>
      <TableRow className="border-border/60 bg-muted/35 hover:bg-muted/35">
        <TableCell colSpan={columnCount} className="px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="text-[13px] font-semibold tracking-wide text-foreground">
                {groupLabel}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {departmentCount} отд.
              </span>
            </div>
            <div className="flex items-center gap-3 text-[12px] tabular-nums text-muted-foreground">
              <span>{formatDeptHours(stageHours)} ч</span>
              <span className="text-border">·</span>
              <span>
                Итог{" "}
                <span className="font-medium text-foreground">
                  {formatDeptMoney(stageTotal)}
                </span>
              </span>
            </div>
          </div>
        </TableCell>
      </TableRow>
      {children}
    </>
  );
}

function DepartmentBlock({
  expanded,
  showFixed,
  columnCount,
  deptLabel,
  noVolume = false,
  noVolumeAccepted = false,
  managerName,
  lineCount,
  hours,
  deadline,
  fixedExpenses,
  total,
  statusLabel,
  statusColor = null,
  canEdit = true,
  canDelete = true,
  canDeleteLine = true,
  onToggle,
  onAddLine,
  onDelete,
  deadlineField,
  deadlineInput,
  contextSaved,
  onDeadlineChange,
  descriptionField,
  descriptionInput,
  onDescriptionChange,
  onSaveContext,
  onCancelContext,
  comment,
  laborCost,
  lines,
  nested,
  lineFields,
  scheduleKits,
  valueContext,
  entities,
  onEditLine,
  onDeleteLine,
}: {
  expanded: boolean;
  showFixed: boolean;
  columnCount: number;
  deptLabel: string;
  noVolume?: boolean;
  noVolumeAccepted?: boolean;
  managerName: string | null;
  lineCount: number;
  hours: number;
  deadline: number | null;
  fixedExpenses: number;
  total: number;
  statusLabel: string;
  statusColor?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
  canDeleteLine?: boolean;
  onToggle: () => void;
  onAddLine: () => void;
  onDelete: () => void;
  deadlineField: boolean;
  deadlineInput: string;
  /** Persisted deadline+description — not draft keystrokes. */
  contextSaved: boolean;
  onDeadlineChange: (value: string) => void;
  descriptionField: boolean;
  descriptionInput: string;
  onDescriptionChange: (value: string) => void;
  onSaveContext: () => void | Promise<void>;
  onCancelContext: () => void;
  comment: string;
  laborCost: number;
  lines: EntityRecord[];
  nested: EntityTableNestedTarget | null;
  lineFields: DeptCalculationsSubtaskFields | null;
  scheduleKits: readonly ScheduleKitRef[];
  valueContext: EntityValueContext;
  entities: Entity[];
  onEditLine: (line: EntityRecord) => void;
  onDeleteLine: (line: EntityRecord) => void;
}) {
  const showContextPanel = deadlineField || descriptionField;
  const deadlineFilled = !deadlineField || deadlineInput.trim().length > 0;
  /** Подзадачи нельзя добавлять без срока выполнения работы. */
  const canAddLines = deadlineFilled;
  const [editingContext, setEditingContext] = useState(false);
  // Stay in the editor until Save/Cancel — drafts must not auto-collapse.
  // Already-saved rows stay editable via pencil → same Save path (rewrite OK).
  const showContextForm = canEdit && (!contextSaved || editingContext);

  async function handleSaveContext() {
    try {
      await onSaveContext();
      setEditingContext(false);
    } catch (error: unknown) {
      notifyError("Не удалось сохранить срок и описание", error);
      throw error;
    }
  }

  function handleCancelContext() {
    onCancelContext();
    setEditingContext(false);
  }

  function handleAddLineClick() {
    if (!canAddLines) {
      setEditingContext(true);
      return;
    }
    onAddLine();
  }

  return (
    <>
      <TableRow
        className={cn(
          "border-border/60 transition-colors",
          expanded ? "bg-muted/15 hover:bg-muted/15" : "hover:bg-muted/25",
        )}
      >
        <TableCell className={cellClass}>
          <button
            type="button"
            className="flex w-full min-w-0 items-center gap-2 text-left"
            onClick={onToggle}
            aria-expanded={expanded}
          >
            {expanded ? (
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            )}
            <ManagerCell name={managerName} />
          </button>
        </TableCell>
        <TableCell className={cellClass}>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className="truncate text-[13px] font-medium text-foreground"
              title={deptLabel}
            >
              {deptLabel}
            </span>
            {noVolume ? (
              <span className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                Нет объёмов
              </span>
            ) : null}
          </span>
        </TableCell>
        <TableCell className={cn(cellClass, "text-right")}>
          <MetricCell muted={lineCount === 0}>{lineCount}</MetricCell>
        </TableCell>
        <TableCell className={cn(cellClass, "text-right")}>
          <MetricCell muted={hours === 0}>{formatDeptHours(hours)}</MetricCell>
        </TableCell>
        <TableCell className={cn(cellClass, "text-right")}>
          <MetricCell muted={deadline == null || deadline === 0}>
            {formatDeptDeadlineDays(deadline)}
          </MetricCell>
        </TableCell>
        {showFixed ? (
          <TableCell className={cn(cellClass, "text-right")}>
            <MetricCell muted={fixedExpenses === 0}>
              {formatDeptMoney(fixedExpenses)}
            </MetricCell>
          </TableCell>
        ) : null}
        <TableCell className={cn(cellClass, "text-right font-medium")}>
          <MetricCell muted={total === 0}>{formatDeptMoney(total)}</MetricCell>
        </TableCell>
        <TableCell className={cellClass}>
          <StatusPill label={statusLabel} color={statusColor} />
        </TableCell>
        <TableCell className={cellClass}>
          {canEdit ? (
            <div className="flex items-center justify-end gap-0.5">
              {/* One «Строка» control: row when collapsed, panel when open. */}
              {nested && !expanded ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={cn(
                    "h-7 gap-1 px-2 text-[11px]",
                    !canAddLines && "opacity-60",
                  )}
                  title={
                    canAddLines
                      ? "Добавить подзадачу"
                      : "Сначала укажите срок выполнения работы"
                  }
                  aria-disabled={!canAddLines}
                  onClick={handleAddLineClick}
                >
                  <Plus className="size-3.5" data-icon="inline-start" />
                  Строка
                </Button>
              ) : null}
              {canDelete ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 hover:text-destructive"
                  aria-label="Удалить"
                  onClick={onDelete}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex justify-end">
              <span className="text-[11px] text-muted-foreground/70">
                Только просмотр
              </span>
            </div>
          )}
        </TableCell>
      </TableRow>

      {expanded ? (
        <TableRow className="border-border/60 bg-muted/10 hover:bg-muted/10">
          <TableCell colSpan={columnCount} className="p-0">
            <div className="space-y-3 border-t border-border/50 px-4 py-4">
              {noVolume ? (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
                  <p className="text-sm font-medium text-foreground">
                    Нет объёмов
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {noVolumeAccepted
                      ? "Отдел сообщил, что объёмов нет. ГИП принял пустой расчёт."
                      : "Отдел сообщил, что объёмов нет. Пустой расчёт отправлен на проверку без подзадач."}
                  </p>
                </div>
              ) : null}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    Работы отдела
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Подзадачи ведутся отдельно от общего контекста расчёта
                    отдела.
                  </div>
                </div>
                {canEdit && nested ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={cn(
                      "h-8 shrink-0 gap-1",
                      !canAddLines && "opacity-60",
                    )}
                    title={
                      canAddLines
                        ? "Добавить подзадачу"
                        : "Сначала укажите срок выполнения работы"
                    }
                    aria-disabled={!canAddLines}
                    onClick={handleAddLineClick}
                  >
                    <Plus className="size-3.5" data-icon="inline-start" />
                    Строка
                  </Button>
                ) : null}
              </div>

              {showContextPanel ? (
                <div className="space-y-4 rounded-md border border-border bg-background p-4">
                  {showContextForm ? (
                    <>
                      {deadlineField ? (
                        <div className="grid gap-3 md:grid-cols-[minmax(0,20rem)_auto] md:items-end">
                          <div className="grid gap-1.5">
                            <Label htmlFor={`deadline-${deptLabel}`}>
                              Срок выполнения работы, раб. дни
                              <span className="text-destructive" aria-hidden>
                                {" "}
                                *
                              </span>
                            </Label>
                            <Input
                              id={`deadline-${deptLabel}`}
                              type="number"
                              min="0.5"
                              step="0.5"
                              value={deadlineInput}
                              required
                              aria-required
                              aria-invalid={!deadlineFilled ? true : undefined}
                              className={cn(
                                !deadlineFilled &&
                                  "border-destructive/60 focus-visible:ring-destructive/30",
                              )}
                              onChange={(event) =>
                                onDeadlineChange(event.target.value)
                              }
                            />
                            {!deadlineFilled ? (
                              <p className="text-[11px] text-destructive/90">
                                Укажите срок, чтобы добавлять подзадачи
                              </p>
                            ) : null}
                          </div>
                          {!descriptionField ? (
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                disabled={!deadlineFilled}
                                onClick={() => handleSaveContext()}
                              >
                                Сохранить срок
                              </Button>
                              {contextSaved && editingContext ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={handleCancelContext}
                                >
                                  Отмена
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {descriptionField ? (
                        <div className="grid gap-1.5">
                          <Label htmlFor={`description-${deptLabel}`}>
                            Описание работ
                          </Label>
                          <RichTextEditor
                            id={`description-${deptLabel}`}
                            value={descriptionInput}
                            placeholder="Общее описание объёма работ для отдела"
                            editorClassName="min-h-20"
                            hint={null}
                            onChange={onDescriptionChange}
                          />
                        </div>
                      ) : null}

                      {descriptionField ? (
                        <div className="flex items-center justify-start gap-2">
                          <Button
                            type="button"
                            disabled={deadlineField && !deadlineFilled}
                            onClick={() => handleSaveContext()}
                          >
                            {deadlineField
                              ? "Сохранить срок и описание"
                              : "Сохранить описание"}
                          </Button>
                          {contextSaved && editingContext ? (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={handleCancelContext}
                            >
                              Отмена
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="flex items-start gap-3">
                      <div
                        className={cn(
                          "grid min-w-0 flex-1 gap-3",
                          deadlineField && descriptionField
                            ? "md:grid-cols-2"
                            : "md:grid-cols-1",
                        )}
                      >
                        {deadlineField ? (
                          <StaticField
                            label="Срок выполнения работы, раб. дни"
                            value={
                              deadlineInput.trim() ? deadlineInput : "Не указан"
                            }
                          />
                        ) : null}
                        {descriptionField ? (
                          <StaticField
                            label="Описание работ"
                            value={
                              isEmptyRichText(descriptionInput)
                                ? "—"
                                : descriptionInput
                            }
                            multiline
                          />
                        ) : null}
                      </div>
                      {canEdit ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                          aria-label="Изменить срок и описание"
                          title="Изменить"
                          onClick={() => setEditingContext(true)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}

              <div
                className={cn(
                  "grid gap-3",
                  showFixed ? "md:grid-cols-5" : "md:grid-cols-4",
                )}
              >
                <StaticField
                  label="Руководитель отдела"
                  value={managerName ?? "Не назначен"}
                />
                <StaticField
                  label="Общие часы"
                  value={`${formatDeptHours(hours)} ч`}
                />
                {showFixed ? (
                  <StaticField
                    label="Фиксированные расходы"
                    value={formatDeptMoney(fixedExpenses)}
                  />
                ) : null}
                <StaticField
                  label="Стоимость трудозатрат"
                  value={formatDeptMoney(laborCost)}
                />
                <StaticField
                  label="Итог отдела"
                  value={formatDeptMoney(total)}
                />
              </div>

              {!isEmptyRichText(comment) ? (
                <div className="rounded-md border border-border bg-background px-3 py-2 text-sm">
                  <div className="mb-1 text-[11px] tracking-wide text-muted-foreground uppercase">
                    Комментарий отдела
                  </div>
                  <RichTextContent value={comment} />
                </div>
              ) : null}

              {nested && lineFields ? (
                <div className="space-y-3 rounded-md border border-border bg-background p-4">
                  {lines.length === 0 ? (
                    <div className="rounded-md border border-dashed border-border bg-muted/10 px-3 py-6 text-center text-xs text-muted-foreground">
                      Подзадачи пока не добавлены.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[1180px] table-fixed text-sm">
                        <colgroup>
                          <col className="w-[22%]" />
                          <col className="w-[14%]" />
                          <col className="w-[10%]" />
                          <col className="w-[10%]" />
                          <col className="w-[16%]" />
                          <col className="w-[16%]" />
                          <col className="w-[8%]" />
                        </colgroup>
                        <thead className="border-b border-border bg-muted/30 text-left text-[11px] tracking-wide text-muted-foreground uppercase">
                          <tr>
                            <th className="px-3 py-2">Подзадача / шаблон</th>
                            <th className="px-3 py-2">Комплекты</th>
                            <th className="px-3 py-2 text-right">
                              Часы / сумма
                            </th>
                            <th className="px-3 py-2 text-right">Стоимость</th>
                            <th className="px-3 py-2">Категория</th>
                            <th className="px-3 py-2">Комментарий</th>
                            <th className="px-3 py-2 text-right">Действия</th>
                          </tr>
                        </thead>
                        <tbody>
                          {lines.map((line) => {
                            const title = resolveDeptLineTitle(
                              valueContext,
                              nested.entity,
                              line,
                              lineFields,
                            );
                            const hoursOrSum = resolveDeptLineHoursOrSum(
                              valueContext,
                              nested.entity,
                              line,
                              entities,
                              lineFields,
                            );
                            const cost = resolveDeptLineCost(
                              valueContext,
                              nested.entity,
                              line,
                              lineFields,
                              hoursOrSum.isHours,
                            );
                            const categoryLabel = resolveDeptLineCategoryLabel(
                              valueContext,
                              line,
                              lineFields,
                            );
                            const taxStatusLabel =
                              resolveDeptLineTaxStatusLabel(
                                valueContext,
                                line,
                                lineFields,
                              );
                            const categoryMissing =
                              !hoursOrSum.isHours &&
                              Boolean(lineFields.category) &&
                              !categoryLabel;
                            const lineComment = lineFields.comment
                              ? (
                                  line.values[lineFields.comment.id] ?? ""
                                ).trim()
                              : "";

                            return (
                              <tr
                                key={line.id}
                                className="border-b border-border/60 last:border-0"
                              >
                                <td className="max-w-0 px-3 py-2.5 align-top font-medium">
                                  <span
                                    className="block whitespace-normal break-words [overflow-wrap:anywhere]"
                                    title={title}
                                  >
                                    {title}
                                  </span>
                                </td>
                                <td className="max-w-0 px-3 py-2.5 align-top text-muted-foreground">
                                  <span className="block whitespace-normal break-words [overflow-wrap:anywhere]">
                                    {nested
                                      ? formatDeptCalcLineKits(
                                          nested.entity,
                                          line.values,
                                          scheduleKits,
                                        ) || "—"
                                      : "—"}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 align-top text-right tabular-nums">
                                  {hoursOrSum.value == null
                                    ? "—"
                                    : formatEntityDecimalTotal(
                                        hoursOrSum.value,
                                      )}
                                </td>
                                <td className="px-3 py-2.5 align-top text-right tabular-nums">
                                  {cost == null ? "—" : formatDeptMoney(cost)}
                                </td>
                                <td className="max-w-0 px-3 py-2.5 align-top">
                                  {categoryMissing ? (
                                    <button
                                      type="button"
                                      className="text-left text-xs font-medium text-destructive underline-offset-2 hover:underline"
                                      onClick={() => onEditLine(line)}
                                    >
                                      Укажите категорию
                                    </button>
                                  ) : (
                                    <span className="block whitespace-normal break-words [overflow-wrap:anywhere] text-sm">
                                      {categoryLabel || "—"}
                                      {taxStatusLabel ? (
                                        <span className="mt-0.5 block text-xs text-muted-foreground">
                                          {taxStatusLabel}
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td className="max-w-0 px-3 py-2.5 align-top text-muted-foreground">
                                  <span className="block whitespace-normal break-words [overflow-wrap:anywhere]">
                                    {lineComment || "—"}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 align-top text-right">
                                  {canEdit ? (
                                    <DropdownMenu>
                                      <DropdownMenuTrigger
                                        render={
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            className="size-7"
                                            aria-label="Действия"
                                          />
                                        }
                                      >
                                        <MoreHorizontal className="size-3.5" />
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent
                                        align="end"
                                        searchable={false}
                                      >
                                        <DropdownMenuItem
                                          onClick={() => onEditLine(line)}
                                        >
                                          Редактировать
                                        </DropdownMenuItem>
                                        {canDeleteLine ? (
                                          <DropdownMenuItem
                                            className="text-destructive"
                                            onClick={() => onDeleteLine(line)}
                                          >
                                            Удалить
                                          </DropdownMenuItem>
                                        ) : null}
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  ) : (
                                    <span className="text-muted-foreground/50">
                                      —
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
