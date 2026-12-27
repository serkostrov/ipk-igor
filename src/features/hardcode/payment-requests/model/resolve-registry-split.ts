import {
  getEntityConfig,
  getEntityRecordById,
  parseEntityRelationIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { findNamedField, findRelationTo } from "../../deal-card/match";
import { loadContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";
import {
  findPaymentRequestStageField,
  isPaymentRequestEntity,
  isPaymentRequestOnDistributionStage,
} from "./match";

export type PaymentRegistrySplitTarget =
  | { status: "ready"; requestEntity: Entity; request: EntityRecord }
  | { status: "no-request" }
  | { status: "missing-request" }
  | {
      status: "not-distribution";
      requestEntity: Entity;
      request: EntityRecord;
      stageName: string;
    };

function requestStageName(entity: Entity, record: EntityRecord): string {
  const stage = findPaymentRequestStageField(entity);
  if (!stage) return "";
  const selected = parseEntityRelationIds(record.values[stage.id]);
  const option = (stage.listOptions ?? []).find((item) =>
    selected.includes(item.id),
  );
  return option?.name.trim() ?? "";
}

export function paymentRegistryRequestId(
  paymentEntity: Entity,
  paymentRecord: EntityRecord,
  requestEntity: Entity | null,
): string {
  const linkField =
    findNamedField(
      paymentEntity,
      ["Заявка на оплату", "Заявки на оплату"],
      ["relation", "belonging"],
    ) ??
    findRelationTo(paymentEntity, requestEntity, [
      "Заявка на оплату",
      "Заявки на оплату",
    ]);
  return linkField
    ? (parseEntityRelationIds(paymentRecord.values[linkField.id])[0] ?? "")
    : "";
}

/** Linked payment request for a registry row, and whether split is allowed. */
export async function resolvePaymentRegistrySplitTarget(
  paymentEntity: Entity,
  paymentRecord: EntityRecord,
  entities: readonly Entity[],
): Promise<PaymentRegistrySplitTarget> {
  const settings = await loadContractPaymentSettings().catch(() => null);
  const requestEntity =
    entities.find((entity) => isPaymentRequestEntity(entity, settings)) ?? null;
  if (!requestEntity) return { status: "missing-request" };

  const requestId = paymentRegistryRequestId(
    paymentEntity,
    paymentRecord,
    requestEntity,
  );
  if (!requestId) return { status: "no-request" };

  const liveEntities = getEntityConfig().entities;
  const liveRequestEntity =
    liveEntities.find((entity) => entity.id === requestEntity.id) ??
    requestEntity;
  const request = await getEntityRecordById(liveRequestEntity, requestId);
  if (!request) return { status: "missing-request" };

  const stageField = findPaymentRequestStageField(liveRequestEntity);
  const onDistribution = isPaymentRequestOnDistributionStage(
    liveRequestEntity,
    stageField ? request.values[stageField.id] : undefined,
  );
  if (!onDistribution) {
    return {
      status: "not-distribution",
      requestEntity: liveRequestEntity,
      request,
      stageName: requestStageName(liveRequestEntity, request),
    };
  }

  return { status: "ready", requestEntity: liveRequestEntity, request };
}
