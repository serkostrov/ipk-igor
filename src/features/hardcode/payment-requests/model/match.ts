import {
  getEntityConfig,
  parseEntityListValueIds,
  type Entity,
} from "@/entities/entity";
import type { ContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

const REQUEST_KEYS = ["Заявка на оплату", "Заявки на оплату"] as const;
const PAYMENT_REGISTRY_KEYS = [
  "Оплата",
  "Оплаты",
  "Оплаты заявок",
  "Реестр платежа",
  "Реестр платежей",
] as const;

/** Stable template / option ids from the distribution migration. */
export const PAYMENT_DISTRIBUTION_SPLIT_TEMPLATE_ID =
  "atpl-prp-distribution-split";
export const PAYMENT_IN_DISTRIBUTION_OPTION_ID =
  "list-prp-payment-in-distribution";

export function isPaymentRequestEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  settings?: ContractPaymentSettings | null,
): boolean {
  const configured = settings?.requestEntityId?.trim() ?? "";
  if (configured && entity.id === configured) return true;
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean);
  return REQUEST_KEYS.some((key) =>
    candidates.some((value) => normalizeName(value) === normalizeName(key)),
  );
}

/** Payment registry («Реестр платежа» / legacy «Оплата»). */
export function isPaymentRegistryEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  settings?: ContractPaymentSettings | null,
): boolean {
  const configured = settings?.paymentEntityId?.trim() ?? "";
  if (configured && entity.id === configured) return true;
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean);
  return PAYMENT_REGISTRY_KEYS.some((key) =>
    candidates.some((value) => normalizeName(value) === normalizeName(key)),
  );
}

function findRequestStageField(entity: Entity) {
  return (
    entity.fields.find((field) => {
      const name = normalizeName(field.name);
      return field.type === "list" && (name === "стадия" || name === "статус");
    }) ?? null
  );
}

export function isPaymentInDistributionOptionId(
  entity: Entity,
  optionId: string,
): boolean {
  const id = optionId.trim();
  if (!id) return false;
  if (id === PAYMENT_IN_DISTRIBUTION_OPTION_ID) return true;
  const stage = findRequestStageField(entity);
  if (!stage) return false;
  return (stage.listOptions ?? []).some(
    (option) =>
      option.id === id && normalizeName(option.name) === "в распределении",
  );
}

export function findPaymentRequestStageField(entity: Entity) {
  return findRequestStageField(entity);
}

function paymentRequestOptionName(entity: Entity, optionId: string): string {
  const stage = findRequestStageField(entity);
  if (!stage) return "";
  const option = (stage.listOptions ?? []).find((item) => item.id === optionId);
  return normalizeName(option?.name ?? "");
}

/** Kanban / stage move that sends the distribution remainder into payment. */
export function isPaymentRequestDistributionToPayMove(
  entity: Entity,
  fromOptionId: string,
  toOptionId: string,
): boolean {
  return (
    paymentRequestOptionName(entity, fromOptionId) ===
      "распределение платежей" &&
    paymentRequestOptionName(entity, toOptionId) === "в оплате"
  );
}

/** Request is on the single distribution stage where split is allowed. */
export function isPaymentRequestOnDistributionStage(
  entity: Entity,
  stageValue: string | undefined,
): boolean {
  const stage = findRequestStageField(entity);
  if (!stage) return false;
  const selected = parseEntityListValueIds(stageValue);
  if (selected.length === 0) return false;
  return (stage.listOptions ?? []).some(
    (option) =>
      selected.includes(option.id) &&
      normalizeName(option.name) === "распределение платежей",
  );
}

/**
 * Hardcode split panel on the founder «дробление» task.
 * Decision and split share «Распределение платежей», so the stage itself
 * is not a match — only the split template / task name.
 */
export function isPaymentDistributionSplitTask(options: {
  entityId: string;
  templateId?: string | null;
  triggerOptionId?: string | null;
  taskName?: string | null;
  settings?: ContractPaymentSettings | null;
}): boolean {
  const templateId = options.templateId?.trim() ?? "";
  if (templateId === PAYMENT_DISTRIBUTION_SPLIT_TEMPLATE_ID) {
    return true;
  }

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (entity && !isPaymentRequestEntity(entity, options.settings)) {
    return false;
  }
  if (!entity && !options.entityId.trim()) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId === PAYMENT_IN_DISTRIBUTION_OPTION_ID) {
    return true;
  }
  if (entity && optionId && isPaymentInDistributionOptionId(entity, optionId)) {
    return true;
  }

  const name = normalizeName(options.taskName ?? "");
  if (!name) return false;
  return name.includes("дроблени");
}
