/**
 * Push planned finance indicators from a TKP calculation into linked Deal and Lead.
 * Source of truth for plan cost/hours is the GIP (and commercial) snapshot.
 */

import {
  findTkpLeadRelationField,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  serializeEntityDecimal,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { isDealsEntity } from "../../deal-card/match";
import type { TkpCommercialCalculation } from "../../tkp-commercial/model/commercial";
import type { ReviewGipCostCalculation } from "../../tkp-gip-cost/model/gip-cost";
import { isLeadsEntity } from "../model/lead-match";

const PLANNED_COST_NAMES = ["Плановая себестоимость"] as const;
const PLANNED_HOURS_NAMES = ["Плановые часы"] as const;
const AMOUNT_WITHOUT_VAT_NAMES = ["Сумма (без НДС)", "Сумма без НДС"] as const;
const DEAL_RELATION_NAMES = ["Сделка", "Сделки"] as const;

export type TkpFinanceSyncMode = "overwrite" | "fill-empty";

export type TkpFinanceIndicators = {
  plannedCost: number | null;
  plannedHours: number | null;
  /** Sale price without VAT from the commercial revision (optional). */
  amountWithoutVat: number | null;
};

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

function findNamedField(
  entity: Entity,
  names: readonly string[],
): EntityField | null {
  const wanted = names.map(normalizeName);
  for (const name of wanted) {
    const field = entity.fields.find(
      (item) => normalizeName(item.name) === name,
    );
    if (field) return field;
  }
  return null;
}

/** Relation on «Разбор ТКП» pointing at the Deal. */
export function findTkpDealRelationField(
  entity: Entity,
  entities: readonly Entity[] = [],
): EntityField | null {
  const byName = entity.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      DEAL_RELATION_NAMES.some(
        (name) => normalizeName(field.name) === normalizeName(name),
      ),
  );
  if (byName) return byName;

  for (const field of entity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entities.find((item) => item.id === targetId);
    if (target && isDealsEntity(target)) return field;
  }
  return null;
}

export function extractTkpFinanceIndicators(input: {
  gipCalculation?: ReviewGipCostCalculation | null;
  commercial?: TkpCommercialCalculation | null;
}): TkpFinanceIndicators {
  const gip = input.gipCalculation ?? null;
  const commercial = input.commercial ?? null;

  const plannedHours =
    gip && "totalHours" in gip && typeof gip.totalHours === "number"
      ? gip.totalHours
      : null;

  const plannedCost =
    gip && typeof gip.costWithFixed === "number"
      ? gip.costWithFixed
      : typeof commercial?.costWithFixed === "number"
        ? commercial.costWithFixed
        : null;

  const amountWithoutVat =
    typeof commercial?.totalBeforeVat === "number"
      ? commercial.totalBeforeVat
      : null;

  return { plannedHours, plannedCost, amountWithoutVat };
}

function hasAnyIndicator(indicators: TkpFinanceIndicators): boolean {
  return (
    indicators.plannedCost != null ||
    indicators.plannedHours != null ||
    indicators.amountWithoutVat != null
  );
}

function buildFinancePatch(
  entity: Entity,
  values: Readonly<Record<string, string>>,
  indicators: TkpFinanceIndicators,
  mode: TkpFinanceSyncMode,
): Record<string, string> | null {
  const patch: Record<string, string> = {};

  const writeNumber = (
    field: EntityField | null,
    value: number | null,
    options?: { onlyIfEmpty?: boolean },
  ) => {
    if (!field || value == null || !Number.isFinite(value)) return;
    const current = (values[field.id] ?? "").trim();
    if (options?.onlyIfEmpty && current) return;
    if (mode === "fill-empty" && current) return;
    const decimals = field.decimals ?? 2;
    const next = serializeEntityDecimal(value, decimals);
    if (current === next) return;
    patch[field.id] = next;
  };

  writeNumber(
    findNamedField(entity, PLANNED_COST_NAMES),
    indicators.plannedCost,
  );
  writeNumber(
    findNamedField(entity, PLANNED_HOURS_NAMES),
    indicators.plannedHours,
  );
  // Amount: fill only when blank — deal amount may already be set manually.
  writeNumber(
    findNamedField(entity, AMOUNT_WITHOUT_VAT_NAMES),
    indicators.amountWithoutVat,
    { onlyIfEmpty: true },
  );

  return Object.keys(patch).length > 0 ? patch : null;
}

async function applyFinancePatch(
  entity: Entity,
  recordId: string,
  indicators: TkpFinanceIndicators,
  mode: TkpFinanceSyncMode,
): Promise<boolean> {
  const record = await getEntityRecordById(entity, recordId);
  if (!record) return false;
  const patch = buildFinancePatch(entity, record.values, indicators, mode);
  if (!patch) return false;
  await updateEntityRecord(entity.id, recordId, patch);
  return true;
}

/**
 * Write planned indicators onto Deal and Lead linked from a TKP record.
 */
export async function syncTkpFinanceIndicatorsToHosts(input: {
  tkpEntity: Entity;
  tkpRecord: EntityRecord;
  entities: readonly Entity[];
  indicators: TkpFinanceIndicators;
  mode?: TkpFinanceSyncMode;
}): Promise<void> {
  const mode = input.mode ?? "overwrite";
  if (
    !isTkpAnalysisEntity(input.tkpEntity) ||
    !hasAnyIndicator(input.indicators)
  ) {
    return;
  }

  const leadField = findTkpLeadRelationField(input.tkpEntity, input.entities);
  const dealField = findTkpDealRelationField(input.tkpEntity, input.entities);

  const leadId = leadField
    ? (parseEntityRelationIds(input.tkpRecord.values[leadField.id])[0] ?? null)
    : null;
  const dealId = dealField
    ? (parseEntityRelationIds(input.tkpRecord.values[dealField.id])[0] ?? null)
    : null;

  const leadEntityId = leadField ? getEntityRelationTargetId(leadField) : null;
  const dealEntityId = dealField ? getEntityRelationTargetId(dealField) : null;

  const leadEntity = leadEntityId
    ? (input.entities.find((item) => item.id === leadEntityId) ?? null)
    : null;
  const dealEntity = dealEntityId
    ? (input.entities.find((item) => item.id === dealEntityId) ?? null)
    : (input.entities.find((item) => isDealsEntity(item)) ?? null);

  const tasks: Array<Promise<boolean>> = [];

  if (leadEntity && leadId) {
    tasks.push(applyFinancePatch(leadEntity, leadId, input.indicators, mode));
  }

  const dealIds = new Set<string>();
  if (dealId) dealIds.add(dealId);

  // TKP often links only to the lead; deals hang off the lead relation.
  if (dealEntity && leadId) {
    const leadOnDeal =
      findNamedField(dealEntity, ["Лид", "Лиды"]) ??
      dealEntity.fields.find(
        (field) =>
          field.type === "relation" &&
          getEntityRelationTargetId(field) === leadEntity?.id,
      );
    if (leadOnDeal) {
      const linked = await getEntityRecordsLinkedByField(
        dealEntity,
        leadOnDeal.id,
        leadId,
      );
      for (const row of linked) dealIds.add(row.id);
    }
  }

  if (dealEntity) {
    for (const id of dealIds) {
      tasks.push(applyFinancePatch(dealEntity, id, input.indicators, mode));
    }
  }

  await Promise.all(tasks);
}

/**
 * Backfill planned indicators on a Deal or Lead from its linked TKP revision.
 */
export async function ensureHostFinanceFromLinkedTkp(input: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  entities: readonly Entity[];
  loadLatestIndicators: (
    tkpEntity: Entity,
    tkpRecord: EntityRecord,
  ) => Promise<TkpFinanceIndicators | null>;
}): Promise<void> {
  const isDeal = isDealsEntity(input.hostEntity);
  const isLead = isLeadsEntity(input.hostEntity);
  if (!isDeal && !isLead) return;

  const tkpEntity =
    input.entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  if (!tkpEntity) return;

  const dealField = findTkpDealRelationField(tkpEntity, input.entities);
  const leadField = findTkpLeadRelationField(tkpEntity, input.entities);

  let tkpRecords: EntityRecord[] = [];
  if (isDeal && dealField) {
    tkpRecords = await getEntityRecordsLinkedByField(
      tkpEntity,
      dealField.id,
      input.hostRecord.id,
    );
  }
  if (tkpRecords.length === 0 && isLead && leadField) {
    tkpRecords = await getEntityRecordsLinkedByField(
      tkpEntity,
      leadField.id,
      input.hostRecord.id,
    );
  }
  if (tkpRecords.length === 0 && isDeal && leadField) {
    const leadOnDeal = findNamedField(input.hostEntity, ["Лид", "Лиды"]);
    const leadId = leadOnDeal
      ? (parseEntityRelationIds(input.hostRecord.values[leadOnDeal.id])[0] ??
        null)
      : null;
    if (leadId) {
      tkpRecords = await getEntityRecordsLinkedByField(
        tkpEntity,
        leadField.id,
        leadId,
      );
    }
  }
  if (tkpRecords.length === 0) return;

  // Prefer the newest linked TKP that actually yields indicators.
  for (const tkpRecord of tkpRecords) {
    const indicators = await input.loadLatestIndicators(tkpEntity, tkpRecord);
    if (!indicators || !hasAnyIndicator(indicators)) continue;
    await applyFinancePatch(
      input.hostEntity,
      input.hostRecord.id,
      indicators,
      "fill-empty",
    );
    return;
  }
}
