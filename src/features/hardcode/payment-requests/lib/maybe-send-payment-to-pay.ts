import {
  getEntityConfig,
  isEntityNameField,
  parseEntityListValueIds,
  refreshEntityRecordsByIds,
  type Entity,
} from "@/entities/entity";
import { extractIsoDate } from "@/shared/lib/business-days";
import {
  findPaymentRequestStageField,
  isPaymentRequestDistributionToPayMove,
  isPaymentRequestEntity,
} from "../model/match";
import { requestPaymentSendToPayDialog } from "../model/send-to-pay-dialog-store";

function findRequestDateField(entity: Entity) {
  return (
    entity.fields.find((field) => {
      const name = field.name
        .trim()
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е");
      return (
        field.type === "datetime" &&
        (name === "согласованная плановая дата" || name === "плановая дата")
      );
    }) ?? null
  );
}

function findRequestDesiredDateField(entity: Entity) {
  return (
    entity.fields.find((field) => {
      const name = field.name
        .trim()
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е");
      return (
        field.type === "datetime" &&
        (name === "желаемая дата платежа" || name === "дата платежа")
      );
    }) ?? null
  );
}

function listOptionId(value: string) {
  return parseEntityListValueIds(value)[0] ?? value.trim();
}

/**
 * Moving a payment request from distribution to «В оплате» asks only for
 * the agreed date and sends the remainder through the payment RPC.
 */
export async function maybeSendPaymentRequestToPayOnStageChange(args: {
  entityId: string;
  recordId: string;
  fieldId: string;
  fromValue: string;
  toValue: string;
  values: Record<string, string>;
}): Promise<"skip" | "handled" | "cancelled"> {
  const entity =
    getEntityConfig().entities.find((item) => item.id === args.entityId) ??
    null;
  if (!entity || !isPaymentRequestEntity(entity)) return "skip";

  const stage = findPaymentRequestStageField(entity);
  if (!stage || stage.id !== args.fieldId) return "skip";
  if (
    !isPaymentRequestDistributionToPayMove(
      entity,
      listOptionId(args.fromValue),
      listOptionId(args.toValue),
    )
  ) {
    return "skip";
  }

  const dateField = findRequestDateField(entity);
  const desiredField = findRequestDesiredDateField(entity);
  const defaultDate =
    extractIsoDate(dateField ? args.values[dateField.id] : "") ??
    extractIsoDate(desiredField ? args.values[desiredField.id] : "");

  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const title = nameField ? (args.values[nameField.id] ?? "").trim() : "";

  const sent = await requestPaymentSendToPayDialog({
    requestId: args.recordId,
    title,
    defaultDate,
  });
  if (!sent) return "cancelled";

  await refreshEntityRecordsByIds([args.recordId]);
  return "handled";
}
