import {
  applyEntityFieldValue,
  applyRelationAutofill,
  erRecordsByIds,
  erRecordsLinked,
  getEntityRelationTargetId,
  parseEntityRelationIds,
  serializeEntityRelationIds,
  toEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { findRelationTo } from "@/features/hardcode/deal-card/match";
import {
  configuredField,
  loadContractPaymentSettings,
} from "@/features/hardcode/deal-card/model/contract-payment-settings";

/** Stable CRM ids for the payment-request relation chain. */
const PAYMENT_REQUEST_ID = "entity-2b29a77b-e6a5-491d-aed7-46b209f10070";
const DEAL_ENTITY_ID = "entity-6a8d74cf-db2d-4374-84ae-0946f385f79e";
const PROJECT_ENTITY_ID = "entity-809a36de-97f7-4c32-9379-20dd8a8120c7";

const REQ_CONTRACT = "field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b";
/** Canonical id; environments may reuse an older relation to the deal. */
const REQ_DEAL = "field-e5598e3f-cdf3-4fd9-802d-8db1e640a529";
const REQ_PROJECT = "field-171c0575-d0f8-4097-992f-e193c7a2435f";
const REQ_COUNTERPARTY = "field-06b36e6f-ce50-4003-bf1b-19e74e8e5695";
const REQ_LEGAL = "field-ad2db42e-bf73-49b9-9d6b-121ae4660329";

const PROJECT_COUNTERPARTY = "field-b5afd04d-238d-4a26-9659-446e237618dc";

function findEntity(entities: readonly Entity[], id: string): Entity | null {
  return entities.find((item) => item.id === id) ?? null;
}

/** One record of `entity` with all its stored fields, read on the server. */
async function readRecord(
  entity: Entity,
  recordId: string,
): Promise<EntityRecord | null> {
  const { records } = await erRecordsByIds([recordId], {
    fieldIds: entity.fields.map((field) => field.id),
  });
  const view = records.find(
    (item) => item.id === recordId && item.entityId === entity.id,
  );
  return view ? toEntityRecord(view) : null;
}

/** The only record of `entity` whose `fieldId` links `parentId`, else null. */
async function readSingleLinked(
  entity: Entity,
  fieldId: string,
  parentId: string,
): Promise<EntityRecord | null> {
  const { items } = await erRecordsLinked(entity.id, fieldId, parentId, {
    limit: 2,
  });
  return items.length === 1 ? toEntityRecord(items[0]!) : null;
}

/** Deal link on the payment request: canonical id, else any relation → deal. */
function resolveRequestDealFieldId(
  entity: Pick<Entity, "fields">,
  entities: readonly Entity[] = [],
): string | null {
  if (entity.fields.some((field) => field.id === REQ_DEAL)) return REQ_DEAL;
  const dealEntity =
    findEntity(entities, DEAL_ENTITY_ID) ??
    ({
      id: DEAL_ENTITY_ID,
      name: "Сделка",
      namePlural: "Сделки",
      fields: [],
    } as unknown as Entity);
  return (
    findRelationTo(entity as Entity, dealEntity, ["Сделка", "Сделки"])?.id ??
    null
  );
}

function isRequestDealField(
  entity: Pick<Entity, "id" | "fields">,
  field: Pick<EntityField, "id" | "type" | "relationEntityId">,
): boolean {
  if (entity.id !== PAYMENT_REQUEST_ID) return false;
  if (field.id === REQ_DEAL) return true;
  if (field.type !== "relation" && field.type !== "belonging") return false;
  return getEntityRelationTargetId(field as EntityField) === DEAL_ENTITY_ID;
}

function firstRelationId(
  record: EntityRecord,
  field: EntityField | null,
): string | null {
  if (!field) return null;
  return parseEntityRelationIds(record.values[field.id] ?? "")[0] ?? null;
}

function setRelationValue(
  entity: Entity,
  values: Record<string, string>,
  fieldId: string,
  relatedId: string | null,
  entities: readonly Entity[],
): Record<string, string> {
  const nextValue = relatedId ? serializeEntityRelationIds([relatedId]) : "";
  if ((values[fieldId] ?? "") === nextValue) return values;
  return applyEntityFieldValue(entity, values, fieldId, nextValue, entities);
}

function copyRelationIfEmpty(
  entity: Entity,
  values: Record<string, string>,
  targetFieldId: string,
  sourceRecord: EntityRecord,
  sourceField: EntityField | null,
  entities: readonly Entity[],
): Record<string, string> {
  if (!sourceField) return values;
  if ((values[targetFieldId] ?? "").trim()) return values;
  const relatedId = firstRelationId(sourceRecord, sourceField);
  if (!relatedId) return values;
  return setRelationValue(entity, values, targetFieldId, relatedId, entities);
}

async function applyContractBridgeAutofill(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[],
  contractEntity: Entity,
  contractId: string,
): Promise<Record<string, string>> {
  const contractField = entity.fields.find(
    (field) => field.id === REQ_CONTRACT,
  );
  if (!contractField) {
    return setRelationValue(entity, values, REQ_CONTRACT, contractId, entities);
  }
  const next = setRelationValue(
    entity,
    values,
    REQ_CONTRACT,
    contractId,
    entities,
  );
  const contractRecord = await readRecord(contractEntity, contractId);
  if (!contractRecord) return next;
  return applyRelationAutofill({
    entity,
    field: contractField,
    values: next,
    entities,
    relatedRecord: contractRecord,
  });
}

async function cascadeFromDeal(options: {
  entity: Entity;
  values: Record<string, string>;
  entities: readonly Entity[];
}): Promise<Record<string, string>> {
  const { entity, entities } = options;
  let next = options.values;
  const dealFieldId = resolveRequestDealFieldId(entity, entities);
  if (!dealFieldId) return next;
  const dealId = parseEntityRelationIds(next[dealFieldId] ?? "")[0] ?? null;
  if (!dealId) return next;

  const settings = await loadContractPaymentSettings();
  if (!settings) return next;

  const dealEntity = findEntity(entities, settings.dealEntityId);
  const contractEntity = findEntity(entities, settings.contractEntityId);
  const projectEntity = findEntity(entities, PROJECT_ENTITY_ID);

  const dealRecord = dealEntity ? await readRecord(dealEntity, dealId) : null;
  if (dealRecord && dealEntity) {
    next = copyRelationIfEmpty(
      entity,
      next,
      REQ_COUNTERPARTY,
      dealRecord,
      configuredField(dealEntity, settings.deal.counterparty),
      entities,
    );
    next = copyRelationIfEmpty(
      entity,
      next,
      REQ_LEGAL,
      dealRecord,
      configuredField(dealEntity, settings.deal.legal),
      entities,
    );
  }

  if (contractEntity && settings.contract.deal.trim()) {
    const contract = await readSingleLinked(
      contractEntity,
      settings.contract.deal,
      dealId,
    );
    if (contract) {
      return applyContractBridgeAutofill(
        entity,
        next,
        entities,
        contractEntity,
        contract.id,
      );
    }
  }

  // No unique contract — still pull a unique project linked to the deal.
  if (projectEntity && dealEntity) {
    const projectDealField = findRelationTo(projectEntity, dealEntity, [
      "Сделка",
    ]);
    if (projectDealField) {
      const project = await readSingleLinked(
        projectEntity,
        projectDealField.id,
        dealId,
      );
      if (project) {
        next = setRelationValue(
          entity,
          next,
          REQ_PROJECT,
          project.id,
          entities,
        );
        next = copyRelationIfEmpty(
          entity,
          next,
          REQ_COUNTERPARTY,
          project,
          configuredField(projectEntity, PROJECT_COUNTERPARTY),
          entities,
        );
      }
    }
  }

  return next;
}

async function cascadeFromProject(options: {
  entity: Entity;
  values: Record<string, string>;
  entities: readonly Entity[];
}): Promise<Record<string, string>> {
  const { entity, entities } = options;
  let next = options.values;
  const projectId = parseEntityRelationIds(next[REQ_PROJECT] ?? "")[0] ?? null;
  if (!projectId) return next;

  const settings = await loadContractPaymentSettings();
  const projectEntity = findEntity(entities, PROJECT_ENTITY_ID);
  if (!projectEntity) return next;

  const projectRecord = await readRecord(projectEntity, projectId);
  if (!projectRecord) return next;

  const dealEntity = settings
    ? findEntity(entities, settings.dealEntityId)
    : null;
  const contractEntity = settings
    ? findEntity(entities, settings.contractEntityId)
    : null;

  const projectDealField = findRelationTo(projectEntity, dealEntity, [
    "Сделка",
  ]);
  const projectContractField = findRelationTo(projectEntity, contractEntity, [
    "Договор",
  ]);

  const dealId = firstRelationId(projectRecord, projectDealField);
  const requestDealFieldId = resolveRequestDealFieldId(entity, entities);
  if (dealId && requestDealFieldId) {
    next = setRelationValue(entity, next, requestDealFieldId, dealId, entities);
  }

  next = copyRelationIfEmpty(
    entity,
    next,
    REQ_COUNTERPARTY,
    projectRecord,
    configuredField(projectEntity, PROJECT_COUNTERPARTY),
    entities,
  );

  const contractId = firstRelationId(projectRecord, projectContractField);
  if (contractId && contractEntity) {
    return applyContractBridgeAutofill(
      entity,
      next,
      entities,
      contractEntity,
      contractId,
    );
  }

  // Project has deal but no contract — fill counterparty/legal from the deal.
  if (dealId && dealEntity && settings) {
    const dealRecord = await readRecord(dealEntity, dealId);
    if (dealRecord) {
      next = copyRelationIfEmpty(
        entity,
        next,
        REQ_COUNTERPARTY,
        dealRecord,
        configuredField(dealEntity, settings.deal.counterparty),
        entities,
      );
      next = copyRelationIfEmpty(
        entity,
        next,
        REQ_LEGAL,
        dealRecord,
        configuredField(dealEntity, settings.deal.legal),
        entities,
      );
    }
  }

  return next;
}

/** Whether this relation change should run the payment-request cascade. */
export function isPaymentRequestRelationCascadeField(
  entity: Pick<Entity, "id" | "fields">,
  field: Pick<EntityField, "id" | "type" | "relationEntityId">,
): boolean {
  if (entity.id !== PAYMENT_REQUEST_ID) return false;
  if (field.id === REQ_PROJECT) return true;
  return isRequestDealField(entity, field);
}

/**
 * After the user picks Сделка / Проект on a payment request, pull the rest of
 * the chain (contract → project / counterparty / legal) via reverse lookups.
 * Contract-driven autofill stays in schema `autofillFrom`.
 */
export async function applyPaymentRequestRelationCascade(options: {
  entity: Entity;
  field: EntityField;
  values: Record<string, string>;
  entities: readonly Entity[];
}): Promise<Record<string, string>> {
  if (!isPaymentRequestRelationCascadeField(options.entity, options.field)) {
    return options.values;
  }
  if (isRequestDealField(options.entity, options.field)) {
    return cascadeFromDeal(options);
  }
  if (options.field.id === REQ_PROJECT) {
    return cascadeFromProject(options);
  }
  return options.values;
}
