import { useEffect, useMemo, useRef } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useCurrentRole } from "@/entities/access";
import {
  collectDeptCalculationSiblingRecords,
  collectTkpStageDepartmentPairs,
  findDeptCalculationsGroupsField,
  getEntityFieldDisplayName,
  getEntityListParentField,
  getVisibleListOptions,
  isDeptCalculationsEntity,
  isEntityNameField,
  parseEntityListValueIds,
  resolveEntityListFieldPresentation,
  serializeTkpStageDepartmentPairs,
  useCurrentUserRecordId,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { getSessionUser } from "@/entities/session";
import {
  filterDeptCalculationRecordsForAssignee,
  isTkpAnalysisEntity,
  isTkpDepartmentHeadRole,
  isTkpDeptCalculationsBrowseOnlyRole,
  isTkpGipRole,
  isTkpLeadGipRole,
  roleCanEditDeptCalculations,
  excludePaymentRegistryPaidStatusOptions,
  resolveDeptCalculationsHostFields,
  resolveEditableDeptCalculationRecordIds,
  TkpGipExecutionDurationAsk,
  useDeptCalcRows,
  TkpMissingSourceAsk,
  TkpReviewHardcodeSlot,
} from "@/features/hardcode";
import { RecordFieldControl } from "@/pages/entity/ui/RecordFieldControl";
import { DeptCalculationsView } from "@/pages/entity/ui/DeptCalculationsView";
import type {
  RelatedAskEmptyRelation,
  RelatedAskGroup,
} from "../lib/task-related-ask";

/** Stable loading fallbacks so async-backed memos don't churn renders. */
const EMPTY_DISPLAY_GROUPS: DisplayAskGroup[] = [];
const EMPTY_DEPT_RECORDS: EntityRecord[] = [];

/** One relationGroups value with all stage×department pairs from sibling rows. */
function mergeDeptCalculationGroupsValue(
  entity: Entity,
  records: readonly EntityRecord[],
): string {
  const groupsField = findDeptCalculationsGroupsField(entity);
  if (!groupsField) return "";
  const pairs = records.flatMap((record) =>
    collectTkpStageDepartmentPairs(record.values[groupsField.id]),
  );
  return serializeTkpStageDepartmentPairs(pairs);
}

type DisplayAskGroup = RelatedAskGroup & {
  /** Merged stage×department tree for the fill picker (fan-out siblings). */
  mergedGroupsValue?: string;
};

/**
 * Rows of the ask's «Расчёты отделов»: those of the «Разбор ТКП» read on the
 * server (`tkpRows`, null while loading), else every fan-out sibling of the
 * asked rows under the parent.
 */
async function loadDeptCalculationRows(
  entity: Entity,
  recordIds: readonly string[],
  softFillParent: { entity: Entity; record: EntityRecord } | null,
  tkpRows: EntityRecord[] | null | undefined,
): Promise<EntityRecord[]> {
  if (tkpRows !== undefined) return tkpRows ?? EMPTY_DEPT_RECORDS;
  return collectDeptCalculationSiblingRecords(
    entity,
    recordIds,
    softFillParent != null
      ? { entity: softFillParent.entity, recordId: softFillParent.record.id }
      : null,
  );
}

/**
 * Related ask for «Расчёты отделов»: prefer the departments table (stage
 * groups). Flat field controls remain a fallback when the groups field is
 * the only ask (department selection step).
 * `tkpRows`: rows of a «Разбор ТКП» parent (null while loading); undefined
 * for any other parent.
 */
async function collapseDeptCalculationGroups(
  groups: RelatedAskGroup[],
  entities: Entity[],
  softFillParent: { entity: Entity; record: EntityRecord } | null,
  tkpRows: EntityRecord[] | null | undefined,
): Promise<DisplayAskGroup[]> {
  const deptByEntity = new Map<string, RelatedAskGroup[]>();
  const other: DisplayAskGroup[] = [];

  for (const group of groups) {
    if (!isDeptCalculationsEntity(group.relatedEntity)) {
      other.push(group);
      continue;
    }
    const list = deptByEntity.get(group.relatedEntity.id) ?? [];
    list.push(group);
    deptByEntity.set(group.relatedEntity.id, list);
  }

  const collapsed: DisplayAskGroup[] = [];
  for (const [entityId, list] of deptByEntity) {
    const primary = list[0];
    if (!primary) continue;
    const live =
      entities.find((item) => item.id === entityId) ?? primary.relatedEntity;
    const recordIds = [...new Set(list.map((item) => item.relatedRecordId))];
    // Ask layout may only list a subset — pull every fan-out sibling that
    // shares the same parent so stages do not lose departments on reload.
    const records = await loadDeptCalculationRows(
      live,
      recordIds,
      softFillParent,
      tkpRows,
    );
    const groupsField = findDeptCalculationsGroupsField(live);
    const mergedGroupsValue = mergeDeptCalculationGroupsValue(live, records);
    const fields = primary.fields;

    collapsed.push({
      ...primary,
      relatedEntity: live,
      relatedRecordTitle:
        records.length > 1
          ? `${live.namePlural.trim() || live.name.trim() || "Записи"} · ${records.length}`
          : primary.relatedRecordTitle,
      fields: fields.map((row) =>
        groupsField && row.field.id === groupsField.id
          ? { ...row, relationGroupsMode: "full" as const }
          : row,
      ),
      ...(mergedGroupsValue ? { mergedGroupsValue } : {}),
    });
  }

  return [...collapsed, ...other];
}

function collectDeptCalcAskBundle(
  groups: RelatedAskGroup[],
  entities: Entity[],
): {
  entity: Entity;
  recordIds: string[];
  relationLabel: string;
  /**
   * Host fields (срок / описание / …) that this ask actually requests —
   * folded into the departments table instead of flat controls.
   */
  tableFieldIds: Set<string>;
  /**
   * Selection step asks only «Стадия/отделы» — keep the groups picker,
   * do not embed the fill table yet.
   */
  selectionOnly: boolean;
  /** Asks that still need flat controls (e.g. stage/dept picker). */
  leftoverFields: RelatedAskGroup["fields"];
  primary: RelatedAskGroup;
} | null {
  const deptGroups = groups.filter((group) =>
    isDeptCalculationsEntity(group.relatedEntity),
  );
  if (deptGroups.length === 0) return null;
  const primary = deptGroups[0]!;
  const entity =
    entities.find((item) => item.id === primary.relatedEntity.id) ??
    primary.relatedEntity;
  const hostFields = resolveDeptCalculationsHostFields(entity);
  const groupsField = findDeptCalculationsGroupsField(entity);
  const askedFieldIds = new Set(primary.fields.map((row) => row.field.id));
  const hostTableFieldIds = new Set(
    [hostFields.deadline, hostFields.description, hostFields.comment]
      .filter(Boolean)
      .map((field) => field!.id),
  );
  const tableFieldIds = new Set(
    [...hostTableFieldIds].filter((id) => askedFieldIds.has(id)),
  );
  // Selection step: only the stage/department picker is asked.
  const selectionOnly = Boolean(
    groupsField &&
    askedFieldIds.size > 0 &&
    [...askedFieldIds].every((id) => id === groupsField.id),
  );
  // Fill step (or any ask beyond selection): always embed the table so
  // lines/subtasks are created in-task without opening the TKP card.
  const showFillTable = !selectionOnly;
  const leftoverFields = primary.fields.filter((row) => {
    if (showFillTable && hostTableFieldIds.has(row.field.id)) return false;
    if (showFillTable && tableFieldIds.has(row.field.id)) return false;
    // On a fill-table step, groups are already chosen — hide the picker.
    if (groupsField && row.field.id === groupsField.id && showFillTable) {
      return false;
    }
    // Name is only a stand-in so a stale field id still opens the table.
    if (showFillTable && isEntityNameField(row.field)) return false;
    return true;
  });
  return {
    entity,
    recordIds: [...new Set(deptGroups.map((item) => item.relatedRecordId))],
    relationLabel: primary.relationLabel,
    tableFieldIds,
    selectionOnly,
    leftoverFields,
    primary,
  };
}

export function TaskRelatedAskFields({
  groups,
  emptyRelations,
  values,
  entities,
  ctx,
  disabled,
  onChange,
  taskId,
  softFillParent = null,
  assigneeUserId = null,
  onSeedChange,
  pinGipExecutionDuration = false,
  pinExecutionDuration = false,
}: {
  groups: RelatedAskGroup[];
  emptyRelations: RelatedAskEmptyRelation[];
  values: Record<string, string>;
  entities: Entity[];
  ctx: EntityValueContext;
  disabled?: boolean;
  onChange: (valueKey: string, value: string) => void;
  /** The task on screen: opens the rows when the role scope hides the TKP. */
  taskId: string | null;
  /**
   * Sync draft from live fan-out siblings without marking the form dirty
   * (avoids re-persist of a partial merge right after save).
   */
  onSeedChange?: (valueKey: string, value: string) => void;
  softFillParent?: { entity: Entity; record: EntityRecord } | null;
  /** Task assignee — filters «Расчёты отделов» to this head’s stages. */
  assigneeUserId?: string | null;
  /** Pin «Общий срок выполнения работ» at the top of the fill form (GIP tasks). */
  pinGipExecutionDuration?: boolean;
  /** Same duration field on related-lead labor fill, without GIP form parity. */
  pinExecutionDuration?: boolean;
}) {
  const role = useCurrentRole();
  const currentUserRecordId = useCurrentUserRecordId();
  /**
   * GIP fill task (pinned duration): assignee acts as GIP for this form —
   * full table + «Расчёт ГИПа», even if the role is «руководитель отдела»
   * (head of the GIP department). Ordinary dept-fill tasks stay scoped.
   */
  const gipFillTaskParity = Boolean(pinGipExecutionDuration);
  const restrictToOwnDepartments =
    !gipFillTaskParity && isTkpDepartmentHeadRole(role);
  /** Chief / GD / commercial head: every dept visible; edit only with ACL update. */
  const browseOnlyDeptCalcs = isTkpDeptCalculationsBrowseOnlyRole(role);
  const viewerUserIds = useMemo(() => {
    const sessionId = getSessionUser()?.id ?? null;
    return [assigneeUserId, currentUserRecordId, sessionId].filter(
      (id): id is string => Boolean(id),
    );
  }, [assigneeUserId, currentUserRecordId]);
  const showGipDurationAsk =
    (pinGipExecutionDuration || pinExecutionDuration) &&
    softFillParent != null &&
    isTkpAnalysisEntity(softFillParent.entity);
  const deptBundle = useMemo(
    () => collectDeptCalcAskBundle(groups, entities),
    [groups, entities],
  );
  const tkpParentId =
    softFillParent != null && isTkpAnalysisEntity(softFillParent.entity)
      ? softFillParent.record.id
      : null;
  const tkpRowsQuery = useDeptCalcRows(
    tkpParentId ? (deptBundle?.entity ?? null) : null,
    tkpParentId,
    taskId,
  );
  const tkpRows = tkpParentId ? (tkpRowsQuery.data ?? null) : undefined;

  const displayGroupsValue = useAsyncValue(
    () =>
      collapseDeptCalculationGroups(groups, entities, softFillParent, tkpRows),
    [groups, entities, softFillParent, tkpRows],
  );
  const displayGroups =
    displayGroupsValue.status === "ready"
      ? displayGroupsValue.value
      : EMPTY_DISPLAY_GROUPS;

  const aclCanEditDeptCalcs =
    deptBundle != null &&
    roleCanEditDeptCalculations(role, deptBundle.entity.id);
  /** Lead GIP (or GIP-fill assignee) may edit «ГИП» rows — unless ACL grants full correction. */
  const forceLeadGip =
    !aclCanEditDeptCalcs && (gipFillTaskParity || isTkpLeadGipRole(role));
  const forceShowAllDepartments =
    gipFillTaskParity ||
    isTkpGipRole(role) ||
    browseOnlyDeptCalcs ||
    aclCanEditDeptCalcs;

  const deptTableRecordsValue = useAsyncValue(async () => {
    if (!deptBundle) return EMPTY_DEPT_RECORDS;
    const live =
      entities.find((item) => item.id === deptBundle.entity.id) ??
      deptBundle.entity;
    const linked = await loadDeptCalculationRows(
      live,
      deptBundle.recordIds,
      softFillParent,
      tkpRows,
    );
    return filterDeptCalculationRecordsForAssignee({
      entity: live,
      records: linked,
      entities,
      assigneeUserId,
      assigneeUserIds: viewerUserIds,
      leadParent: softFillParent,
      restrictToOwnDepartments,
      forceShowAllDepartments,
    });
  }, [
    assigneeUserId,
    deptBundle,
    entities,
    forceShowAllDepartments,
    restrictToOwnDepartments,
    softFillParent,
    tkpRows,
    viewerUserIds,
  ]);
  const deptTableRecords =
    deptTableRecordsValue.status === "ready"
      ? deptTableRecordsValue.value
      : EMPTY_DEPT_RECORDS;

  const editableDeptRecordIdsValue = useAsyncValue(async () => {
    if (!deptBundle) return null;
    // Role matrix update → full correction (all visible rows).
    if (aclCanEditDeptCalcs) return null;
    // Browse-only roles without update: visible, not editable.
    if (browseOnlyDeptCalcs) return new Set<string>();
    const live =
      entities.find((item) => item.id === deptBundle.entity.id) ??
      deptBundle.entity;
    return resolveEditableDeptCalculationRecordIds({
      entity: live,
      records: deptTableRecords,
      entities,
      assigneeUserId,
      assigneeUserIds: viewerUserIds,
      leadParent: softFillParent,
      restrictToOwnDepartments,
      forceLeadGip,
    });
  }, [
    aclCanEditDeptCalcs,
    assigneeUserId,
    browseOnlyDeptCalcs,
    deptBundle,
    deptTableRecords,
    entities,
    forceLeadGip,
    restrictToOwnDepartments,
    softFillParent,
    viewerUserIds,
  ]);
  const editableDeptRecordIds =
    editableDeptRecordIdsValue.status === "ready"
      ? editableDeptRecordIdsValue.value
      : // Avoid flashing full-edit controls while the async set resolves.
        aclCanEditDeptCalcs
        ? null
        : browseOnlyDeptCalcs || restrictToOwnDepartments
          ? new Set<string>()
          : null;

  const flatGroups = useMemo(() => {
    if (!deptBundle) return displayGroups;
    const nonDept = displayGroups.filter(
      (group) => !isDeptCalculationsEntity(group.relatedEntity),
    );
    if (deptBundle.leftoverFields.length === 0) return nonDept;
    return [
      {
        ...deptBundle.primary,
        relatedEntity: deptBundle.entity,
        fields: deptBundle.leftoverFields,
      },
      ...nonDept,
    ];
  }, [displayGroups, deptBundle]);

  const onChangeRef = useRef(onChange);
  const onSeedChangeRef = useRef(onSeedChange);
  const valuesRef = useRef(values);
  /** Last value we auto-seeded per key — allows growing as siblings load. */
  const lastAutoSeedRef = useRef<Record<string, string>>({});
  useEffect(() => {
    onChangeRef.current = onChange;
    onSeedChangeRef.current = onSeedChange;
    valuesRef.current = values;
  }, [onChange, onSeedChange, values]);

  // Expand a pristine live draft (empty / single fan-out row) to the full
  // sibling tree. Never overwrite a user-edited draft — that restored deletes
  // and randomly wiped stages while autosave was still writing siblings.
  useEffect(() => {
    const seed = onSeedChangeRef.current ?? onChangeRef.current;
    for (const group of displayGroups) {
      if (!isDeptCalculationsEntity(group.relatedEntity)) continue;
      const groupsField = findDeptCalculationsGroupsField(group.relatedEntity);
      if (!groupsField || !group.mergedGroupsValue) continue;
      const row = group.fields.find((item) => item.field.id === groupsField.id);
      if (!row) continue;
      const key = row.valueKey;
      const current = valuesRef.current[key] ?? "";
      const merged = group.mergedGroupsValue;
      if (!merged || current === merged) {
        if (current === merged) lastAutoSeedRef.current[key] = merged;
        continue;
      }

      const livePrimary = group.relatedRecord;
      const liveRaw = livePrimary?.values[groupsField.id] ?? "";
      const lastSeeded = lastAutoSeedRef.current[key] ?? "";
      const currentPairs = collectTkpStageDepartmentPairs(current);
      const lastPairs = collectTkpStageDepartmentPairs(lastSeeded);
      // User removed departments — never grow the draft back from live siblings.
      if (lastSeeded !== "" && currentPairs.length < lastPairs.length) {
        continue;
      }
      // Pristine = empty, still equal to live row, or only what we auto-filled.
      const pristine =
        current.trim() === "" ||
        current === liveRaw ||
        (lastSeeded !== "" && current === lastSeeded);
      if (!pristine) continue;

      const mergedPairs = collectTkpStageDepartmentPairs(merged);
      if (mergedPairs.length <= currentPairs.length) continue;
      lastAutoSeedRef.current[key] = merged;
      seed(key, merged);
    }
  }, [displayGroups]);

  if (groups.length === 0 && emptyRelations.length === 0) return null;

  const showDeptTable = Boolean(deptBundle && !deptBundle.selectionOnly);
  const deptEntityForEdit =
    deptBundle != null
      ? (entities.find((item) => item.id === deptBundle.entity.id) ??
        deptBundle.entity)
      : null;

  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Связанные записи
      </p>
      {emptyRelations.map((item) => (
        <p
          key={item.relationFieldId}
          className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground"
        >
          Нет связанных записей «{item.relationLabel}». Они появятся после
          предыдущего шага автоматизации — оставайтесь в задании.
        </p>
      ))}

      {showGipDurationAsk && softFillParent ? (
        <TkpGipExecutionDurationAsk
          entity={softFillParent.entity}
          record={softFillParent.record}
          readOnly={disabled}
          required
        />
      ) : null}

      {showDeptTable && deptBundle ? (
        <div className="flex flex-col gap-2">
          {softFillParent && isTkpAnalysisEntity(softFillParent.entity) ? (
            <TkpReviewHardcodeSlot
              entity={softFillParent.entity}
              record={softFillParent.record}
              readOnly={disabled}
              sections={["gip"]}
              // «Общий срок» only via pinned ask on GIP fill — never in the
              // summary footer on department «Заполнить разбор ТКП».
              hideExecutionDuration
              // GIP fill assignee must see the summary even when the role
              // matrix hides it on the record card (dept-head of GIP).
              forceShowGipCalculation={gipFillTaskParity}
            />
          ) : null}
          <div className="flex flex-col gap-0.5">
            <p className="truncate text-[11px] font-medium text-foreground">
              {deptBundle.relationLabel}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Работы и подзадачи отдела — добавляйте строки здесь, не открывая
              карточку ТКП.
            </p>
          </div>
          {deptTableRecords.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">
              Нет расчётов отделов для этого исполнителя. Дождитесь выбора
              отделов на предыдущем шаге — затем добавьте строки кнопкой
              «Строка» прямо в этом задании.
            </p>
          ) : (
            <DeptCalculationsView
              entity={deptEntityForEdit!}
              records={deptTableRecords}
              leadParent={softFillParent}
              editableRecordIds={disabled ? new Set() : editableDeptRecordIds}
            />
          )}
        </div>
      ) : null}

      {flatGroups.map((group, groupIndex) => {
        const showTitle =
          flatGroups.filter(
            (item) => item.relationFieldId === group.relationFieldId,
          ).length > 1;
        return (
          <div
            key={`${group.relationFieldId}:${group.relatedRecordId}`}
            className={
              groupIndex > 0 || showDeptTable
                ? "flex flex-col gap-3 border-t border-border/50 pt-3.5"
                : "flex flex-col gap-3"
            }
          >
            <p className="truncate text-[11px] font-medium text-muted-foreground">
              {group.relationLabel}
              {showTitle ? (
                <>
                  <span className="text-muted-foreground/50"> · </span>
                  <span className="text-foreground">
                    {group.relatedRecordTitle}
                  </span>
                </>
              ) : null}
            </p>
            {group.fields.map((row) => {
              const field = row.field;
              const relatedEntity = group.relatedEntity;
              const parentField = getEntityListParentField(
                relatedEntity,
                field,
              );
              const relatedRecord = group.relatedRecord;
              const draftOverlay: Record<string, string> = {};
              for (const item of group.fields) {
                const draft = values[item.valueKey];
                if (draft !== undefined) draftOverlay[item.field.id] = draft;
              }
              const relatedMerged = {
                ...(relatedRecord?.values ?? {}),
                ...draftOverlay,
              };
              const groupsField =
                findDeptCalculationsGroupsField(relatedEntity);
              if (
                groupsField &&
                field.id === groupsField.id &&
                group.mergedGroupsValue &&
                !(values[row.valueKey] ?? "").trim()
              ) {
                relatedMerged[groupsField.id] = group.mergedGroupsValue;
              }
              const parentValue = parentField
                ? (relatedMerged[parentField.id] ?? "")
                : undefined;
              const listOptions =
                field.type === "list"
                  ? excludePaymentRegistryPaidStatusOptions(
                      relatedEntity,
                      field,
                      getVisibleListOptions(
                        field,
                        parentValue,
                        parentField,
                        entities,
                      ),
                    )
                  : field.listOptions;
              const listPresentation = resolveEntityListFieldPresentation(
                field,
                entities,
              );
              const listDisabled =
                field.type === "list" &&
                parentField != null &&
                parseEntityListValueIds(parentValue).length === 0;

              return (
                <div key={row.valueKey}>
                  <RecordFieldControl
                    ctx={ctx}
                    entity={relatedEntity}
                    field={field}
                    value={
                      values[row.valueKey] ??
                      (groupsField &&
                      field.id === groupsField.id &&
                      group.mergedGroupsValue
                        ? group.mergedGroupsValue
                        : "")
                    }
                    values={relatedMerged}
                    onChange={(value) => onChange(row.valueKey, value)}
                    onApplyValues={(next) => {
                      for (const item of group.fields) {
                        const nextValue = next[item.field.id];
                        if (nextValue === undefined) continue;
                        if (
                          (relatedMerged[item.field.id] ?? "") === nextValue
                        ) {
                          continue;
                        }
                        onChange(item.valueKey, nextValue);
                      }
                    }}
                    listOptions={listOptions}
                    listDisabled={listDisabled || disabled === true}
                    listDisabledHint={
                      parentField
                        ? `Сначала выберите «${getEntityFieldDisplayName(parentField)}»`
                        : undefined
                    }
                    listMultiple={listPresentation.listMultiple}
                    showColors={listPresentation.listUseColors}
                    listAllowEmpty={!row.required}
                    entities={entities}
                    recordId={group.relatedRecordId}
                    required={row.required}
                    relationGroupsMode={row.relationGroupsMode ?? "full"}
                    softFillParent={softFillParent}
                  />
                </div>
              );
            })}
            {isDeptCalculationsEntity(group.relatedEntity) &&
            !disabled &&
            group.relatedRecord ? (
              <TkpMissingSourceAsk
                entity={group.relatedEntity}
                record={group.relatedRecord}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
