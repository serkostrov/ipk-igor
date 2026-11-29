/**
 * Stages where «Цена ТКП» belongs (manager price + document approval chain).
 * Excludes early GIP cost stages («На заполнении ГИПа», «На согласовании ГИ»).
 */

import {
  getEntityConfig,
  getEntityFieldDisplayName,
  isTkpAnalysisEntity,
  resolveEntityListOptionName,
  type Entity,
  type EntityField,
} from "@/entities/entity";

function normalizeStageName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/**
 * Steps 8–9: GIP / chief cost review — not commercial price.
 * «На согласовании ГИ» (no «гип») ≠ «На согласовании ГИПа».
 */
export function isTkpGipCostReviewStageName(name: string): boolean {
  const normalized = normalizeStageName(name);
  if (!normalized) return false;
  if (normalized.includes("заполнен") && normalized.includes("гип")) {
    return true;
  }
  if (!normalized.includes("согласован")) return false;
  if (
    normalized.includes("гип") ||
    normalized.includes("рко") ||
    normalized.includes("гд") ||
    normalized.includes("гендиректор") ||
    normalized.includes("заказчик") ||
    normalized.includes("коммерч")
  ) {
    return false;
  }
  return (
    normalized.includes(" ги") ||
    normalized.endsWith(" ги") ||
    normalized.includes("главн") ||
    normalized.includes("инженер")
  );
}

/**
 * True for «Цена ТКП», document approval (ГИПа / РКО / ГД), ready/sent.
 * False for «На согласовании ГИ» (chief cost, step 9 — no «гип» suffix).
 */
export function isTkpCommercialPriceStageName(name: string): boolean {
  const normalized = normalizeStageName(name);
  if (!normalized) return false;
  if (isTkpGipCostReviewStageName(normalized)) return false;
  if (normalized.includes("цена")) return true;
  if (normalized.includes("отправ")) return true;
  if (normalized.includes("согласован") && normalized.includes("заказчик")) {
    return true;
  }
  if (normalized.includes("согласован") && normalized.includes("рко")) {
    return true;
  }
  if (
    normalized.includes("согласован") &&
    (normalized.includes("гд") || normalized.includes("гендиректор"))
  ) {
    return true;
  }
  // «На согласовании ГИПа» — not «На согласовании ГИ».
  if (normalized.includes("согласован") && normalized.includes("гип")) {
    return true;
  }
  return false;
}

function isTkpStatusListField(field: EntityField): boolean {
  if (field.type !== "list") return false;
  const name = normalizeStageName(getEntityFieldDisplayName(field));
  return name === "статус" || name.startsWith("статус ");
}

/** Current host status is a commercial / approval stage. */
export function isTkpHostOnCommercialPriceStage(
  hostEntity: Entity,
  hostValues: Record<string, string | undefined>,
  entities: readonly Entity[],
): boolean {
  if (!isTkpAnalysisEntity(hostEntity)) return false;
  for (const field of hostEntity.fields) {
    if (!isTkpStatusListField(field)) continue;
    const name = resolveEntityListOptionName(
      field,
      hostValues[field.id],
      entities,
    );
    if (isTkpGipCostReviewStageName(name)) return false;
    if (isTkpCommercialPriceStageName(name)) return true;
  }
  return false;
}

/**
 * Inject / show the hardcode price tab only when role allows commercial
 * pricing AND the record is on a commercial stage (or already has revisions).
 */
export function shouldShowTkpPriceHardcodeTab(options: {
  showCommercialPricing: boolean;
  onCommercialStage: boolean;
  hasPriceRevisions?: boolean;
}): boolean {
  if (!options.showCommercialPricing) return false;
  return options.onCommercialStage || options.hasPriceRevisions === true;
}

/** Stage option id/name is «Цена ТКП» (manager form task trigger). */
export function isTkpCommercialPriceOptionId(
  hostEntity: Entity,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  const id = optionId.trim();
  if (!id || !isTkpAnalysisEntity(hostEntity)) return false;
  for (const field of hostEntity.fields) {
    if (!isTkpStatusListField(field)) continue;
    const name = resolveEntityListOptionName(field, id, entities);
    if (normalizeStageName(name).includes("цена")) return true;
  }
  return normalizeStageName(id).includes("цена");
}

/**
 * Step 10–11 — manager «Сформировать ТКП» on stage «Цена ТКП».
 * Embeds full commercial price panel (ТЗ: hardcode цена/документ).
 */
export function isTkpCommercialPriceFormAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId && isTkpCommercialPriceOptionId(entity, optionId, entities)) {
    return true;
  }

  const name = normalizeStageName(options.taskName ?? "");
  if (!name || name.includes("переход")) return false;
  return name.includes("сформировать") && name.includes("ткп");
}
