import { nextProcessStageOptionId } from "@/entities/automation";
import {
  getEntityFieldDisplayName,
  getEntityHeaderField,
  getEntityKanbanField,
  parseEntityListValueIds,
  resolveEntityFieldDefaultValue,
  resolveEntityListFieldOptions,
  serializeEntityListValueIds,
  type Entity,
  type EntityField,
  type EntityListOption,
} from "@/entities/entity";
import type { CrmActionStagePlan } from "../model/types";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isListStageField(
  field: EntityField | null | undefined,
): field is EntityField {
  return Boolean(field && field.type === "list" && !field.listMultiple);
}

/** Kanban list, else header list, else a list named «Стадия» / «Статус». */
export function resolveEntityStageField(entity: Entity): EntityField | null {
  const kanban = getEntityKanbanField(entity);
  if (isListStageField(kanban)) return kanban;

  const header = getEntityHeaderField(entity);
  if (isListStageField(header)) return header;

  return (
    entity.fields.find((field) => {
      if (!isListStageField(field)) return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name === "стадия" || name === "статус";
    }) ?? null
  );
}

function visibleStageOptions(
  field: EntityField,
  entities: readonly Entity[],
): EntityListOption[] {
  return resolveEntityListFieldOptions(field, entities).filter(
    (option) => !option.hiddenByDefault,
  );
}

function findDraftOption(options: readonly EntityListOption[]) {
  return (
    options.find((option) => {
      const name = normalizeName(option.name);
      return name === "черновик" || name.startsWith("черновик");
    }) ?? null
  );
}

function optionById(
  options: readonly EntityListOption[],
  optionId: string | null | undefined,
) {
  const id = optionId?.trim() ?? "";
  if (!id) return null;
  return options.find((option) => option.id === id) ?? null;
}

function defaultStageOptionId(
  field: EntityField,
  currentUserRecordId: string | null,
): string | null {
  const raw = resolveEntityFieldDefaultValue(field, currentUserRecordId);
  const ids = parseEntityListValueIds(raw ?? "");
  return ids[0] ?? null;
}

/**
 * Start stage for create-from-«Действие»: draft option, else field default,
 * else the first visible list option. Next stage is the following visible option.
 */
export function resolveCrmActionStagePlan(
  entity: Entity,
  entities: readonly Entity[],
  currentUserRecordId: string | null = null,
): CrmActionStagePlan | null {
  const field = resolveEntityStageField(entity);
  if (!field) return null;

  const options = visibleStageOptions(field, entities);
  if (options.length === 0) return null;

  const draft = findDraftOption(options);
  const fallback =
    optionById(options, defaultStageOptionId(field, currentUserRecordId)) ??
    options[0]!;
  const start = draft ?? fallback;
  const nextId = nextProcessStageOptionId(options, start.id);
  const next = optionById(options, nextId);

  return {
    fieldId: field.id,
    startOptionId: start.id,
    startOptionName: start.name.trim() || "Старт",
    nextOptionId: next?.id ?? null,
    nextOptionName: next ? next.name.trim() || "Следующая стадия" : null,
  };
}

export function stagePlanStartValue(plan: CrmActionStagePlan): string {
  return serializeEntityListValueIds([plan.startOptionId]);
}

export function stagePlanNextValue(plan: CrmActionStagePlan): string | null {
  if (!plan.nextOptionId) return null;
  return serializeEntityListValueIds([plan.nextOptionId]);
}
