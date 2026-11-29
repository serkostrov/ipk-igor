/**
 * Soft keys + list-field resolution for «отправить цену ТКП на согласование».
 * Approval chain itself is automation (decision tasks / stage transitions).
 */

import {
  getEntityFieldDisplayName,
  getEntityFieldListOptions,
  parseEntityListValueIds,
  type Entity,
  type EntityField,
} from "@/entities/entity";

/** Soft: which price revision was submitted for approval. */
export const TKP_APPROVAL_REVISION_KEY = "__tkp_approval_revision_id__";
/** Soft: ISO timestamp of last approval submit. */
export const TKP_APPROVAL_SUBMITTED_AT_KEY = "__tkp_approval_submitted_at__";

const APPROVAL_FIELD_NAMES = [
  "Согласование ТКП",
  "Согласование цены",
  "Статус согласования ТКП",
  "Статус согласования",
  "Согласование документа ТКП",
] as const;

const PENDING_OPTION_NAMES = [
  "На согласовании",
  "Отправлено на согласование",
  "Согласование",
  "На согласовании ТКП",
] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function nameMatches(value: string, keys: readonly string[]): boolean {
  const name = normalizeName(value);
  return keys.some((key) => {
    const needle = normalizeName(key);
    return name === needle || name.includes(needle);
  });
}

/** List field that drives the TKP document approval process (if configured). */
export function findTkpApprovalListField(entity: Entity): EntityField | null {
  return (
    entity.fields.find(
      (field) =>
        field.type === "list" &&
        nameMatches(getEntityFieldDisplayName(field), APPROVAL_FIELD_NAMES),
    ) ?? null
  );
}

/**
 * Option id for «На согласовании» on the approval list field.
 * Returns null when the field/option is not configured.
 */
export function resolveTkpApprovalPendingOptionId(
  field: EntityField,
  entities: readonly Entity[] = [],
): string | null {
  const options = getEntityFieldListOptions(field, entities);
  const match = options.find((option) =>
    nameMatches(option.name, PENDING_OPTION_NAMES),
  );
  return match?.id ?? null;
}

export function readTkpApprovalState(values: Record<string, string>): {
  revisionId: string | null;
  submittedAt: string | null;
} {
  const revisionId = values[TKP_APPROVAL_REVISION_KEY]?.trim() || null;
  const submittedAt = values[TKP_APPROVAL_SUBMITTED_AT_KEY]?.trim() || null;
  return { revisionId, submittedAt };
}

/** Document approval stages on «Статус»: ГИПа / РКО / ГД (not chief cost «ГИ»). */
export function isTkpDocumentApprovalStatusName(name: string): boolean {
  const normalized = normalizeName(name);
  if (!normalized.includes("согласован")) return false;
  if (normalized.includes("заказчик")) return false;
  return (
    normalized.includes("гип") ||
    normalized.includes("рко") ||
    normalized.includes("гд") ||
    normalized.includes("гендиректор")
  );
}

/**
 * Approval chain in progress: dedicated list «На согласовании», or host
 * «Статус» on ГИПа / РКО / ГД (seed ТЗ — no separate approval field).
 */
export function isTkpApprovalInProgress(options: {
  entity: Entity;
  values: Record<string, string | undefined>;
  entities?: readonly Entity[];
}): boolean {
  const entities = options.entities ?? [];
  const dedicated = findTkpApprovalListField(options.entity);
  if (dedicated) {
    const pendingOptionId = resolveTkpApprovalPendingOptionId(
      dedicated,
      entities,
    );
    if (pendingOptionId) {
      const currentId =
        parseEntityListValueIds(
          options.values[dedicated.id] ?? "",
        )[0]?.trim() ?? "";
      if (currentId === pendingOptionId) return true;
    }
  }

  const statusField = findTkpStatusField(options.entity);
  if (!statusField) return false;
  const currentId =
    parseEntityListValueIds(options.values[statusField.id] ?? "")[0]?.trim() ??
    "";
  if (!currentId) return false;
  const optionsList = getEntityFieldListOptions(statusField, entities);
  const current = optionsList.find((option) => option.id === currentId);
  return isTkpDocumentApprovalStatusName(current?.name ?? currentId);
}

/**
 * Ready to kick approval: dedicated list field, or «Статус» → «На согласовании ГИПа».
 */
export function resolveTkpApprovalChainReady(
  entity: Entity,
  entities: readonly Entity[] = [],
): {
  ready: boolean;
  fieldName: string | null;
} {
  const dedicated = findTkpApprovalListField(entity);
  if (
    dedicated &&
    resolveTkpApprovalPendingOptionId(dedicated, entities) != null
  ) {
    return {
      ready: true,
      fieldName:
        getEntityFieldDisplayName(dedicated).trim() ||
        dedicated.name.trim() ||
        null,
    };
  }

  const approveGip = resolveTkpApproveGipStatusOptionId(entity, entities);
  if (approveGip) {
    const statusField = findTkpStatusField(entity);
    return {
      ready: true,
      fieldName: statusField
        ? getEntityFieldDisplayName(statusField).trim() ||
          statusField.name.trim() ||
          "Статус"
        : "Статус",
    };
  }

  return { ready: false, fieldName: null };
}

export function writeTkpApprovalSubmittedPatch(input: {
  entity: Entity;
  entities: readonly Entity[];
  values: Record<string, string>;
  revisionId: string;
  submittedAt?: string;
}): Record<string, string> {
  const submittedAt = input.submittedAt ?? new Date().toISOString();
  const next: Record<string, string> = {
    ...input.values,
    [TKP_APPROVAL_REVISION_KEY]: input.revisionId,
    [TKP_APPROVAL_SUBMITTED_AT_KEY]: submittedAt,
  };

  const field = findTkpApprovalListField(input.entity);
  if (field) {
    const optionId = resolveTkpApprovalPendingOptionId(field, input.entities);
    if (optionId) {
      next[field.id] = optionId;
    }
  }

  return next;
}

/** Soft keys that keep «Цена ТКП» locked after send / cancel. */
export function buildTkpApprovalClearedPatch(): Record<string, string> {
  return {
    [TKP_APPROVAL_REVISION_KEY]: "",
    [TKP_APPROVAL_SUBMITTED_AT_KEY]: "",
  };
}

/** Process trigger list on Разбор ТКП («Статус» / «Стадия»). */
export function findTkpStatusField(entity: Entity): EntityField | null {
  return (
    entity.fields.find((field) => {
      if (field.type !== "list") return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name === "статус" || name === "стадия";
    }) ?? null
  );
}

function resolveTkpStatusOptionId(
  field: EntityField,
  entities: readonly Entity[],
  matchers: readonly ((name: string) => boolean)[],
): string | null {
  const options = getEntityFieldListOptions(field, entities);
  for (const match of matchers) {
    const hit = options.find((option) => match(normalizeName(option.name)));
    if (hit) return hit.id;
  }
  return null;
}

/** First approval-chain stage (ГИП). */
export function resolveTkpApproveGipStatusOptionId(
  entity: Entity,
  entities: readonly Entity[] = [],
): { fieldId: string; optionId: string } | null {
  const field = findTkpStatusField(entity);
  if (!field) return null;
  const optionId = resolveTkpStatusOptionId(field, entities, [
    (name) =>
      name.includes("согласован") &&
      name.includes("гип") &&
      !name.includes("заказчик"),
    (name) => name.includes("на согласован") && name.includes("гип"),
  ]);
  return optionId ? { fieldId: field.id, optionId } : null;
}

/** Terminal «Отправлено» status after send-to-customer. */
export function resolveTkpSentStatusOptionId(
  entity: Entity,
  entities: readonly Entity[] = [],
): { fieldId: string; optionId: string } | null {
  const field = findTkpStatusField(entity);
  if (!field) return null;
  const optionId = resolveTkpStatusOptionId(field, entities, [
    (name) => name === "отправлено" || name.includes("ткп отправл"),
    (name) => name.includes("отправл") && !name.includes("согласован"),
  ]);
  return optionId ? { fieldId: field.id, optionId } : null;
}
