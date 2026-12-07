import {
  getEntityFieldOptions,
  getEntityFieldValueKind,
  getEntityRelationTargetId,
  resolveEntityListFieldOptions,
  type Entity,
} from "@/entities/entity";
import type { ContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";

type Section = "stage" | "order" | "details" | "contract";
type Slot = {
  [K in Section]: {
    section: K;
    key: keyof ContractPaymentSettings[K];
    title: string;
    kind: "number" | "datetime" | "list" | "relation" | "option";
  };
}[Section];

export const stagePaymentBindings = [
  {
    section: "stage",
    key: "contract",
    title: "Договор этапа",
    kind: "relation",
  },
  {
    section: "contract",
    key: "deal",
    title: "Сделка договора",
    kind: "relation",
  },
  { section: "stage", key: "start", title: "Начало этапа", kind: "datetime" },
  { section: "stage", key: "end", title: "Окончание этапа", kind: "datetime" },
  {
    section: "stage",
    key: "net",
    title: "Сумма этапа без НДС",
    kind: "number",
  },
  { section: "stage", key: "rate", title: "Ставка НДС этапа", kind: "number" },
  { section: "stage", key: "vat", title: "НДС этапа", kind: "number" },
  {
    section: "stage",
    key: "gross",
    title: "Сумма этапа с НДС",
    kind: "number",
  },
  {
    section: "stage",
    key: "order",
    title: "Поле порядка оплаты",
    kind: "list",
  },
  { section: "order", key: "advance", title: "Полный аванс", kind: "option" },
  { section: "order", key: "mixed", title: "Частичный аванс", kind: "option" },
  { section: "order", key: "postpay", title: "Постоплата", kind: "option" },
  {
    section: "details",
    key: "advanceNet",
    title: "Аванс без НДС",
    kind: "number",
  },
  {
    section: "details",
    key: "advanceGross",
    title: "Аванс с НДС",
    kind: "number",
  },
  {
    section: "details",
    key: "advanceDate",
    title: "Дата аванса",
    kind: "datetime",
  },
  {
    section: "details",
    key: "acceptance",
    title: "Приёмка этапа, дней",
    kind: "number",
  },
  {
    section: "details",
    key: "acceptanceKind",
    title: "Тип приёмки, дни",
    kind: "list",
  },
  {
    section: "details",
    key: "businessAcceptance",
    title: "Рабочие дни приёмки",
    kind: "option",
  },
  {
    section: "details",
    key: "deferral",
    title: "Срок отсрочки",
    kind: "number",
  },
  {
    section: "details",
    key: "deferralKind",
    title: "Тип дней отсрочки",
    kind: "list",
  },
  {
    section: "details",
    key: "businessDays",
    title: "Рабочие дни отсрочки",
    kind: "option",
  },
] as const satisfies readonly Slot[];

export type StagePaymentBinding = (typeof stagePaymentBindings)[number];

export function paymentBindingOptions(
  slot: StagePaymentBinding,
  settings: ContractPaymentSettings,
  entities: Entity[],
) {
  const ownerId =
    slot.section === "details"
      ? settings.detailsEntityId
      : slot.section === "contract"
        ? settings.contractEntityId
        : settings.stageEntityId;
  const owner = entities.find((entity) => entity.id === ownerId);
  if (!owner) return [];
  if (slot.kind === "option") {
    const sourceId =
      slot.section === "order"
        ? settings.stage.order
        : slot.key === "businessAcceptance"
          ? settings.details.acceptanceKind
          : settings.details.deferralKind;
    const source = owner.fields.find((field) => field.id === sourceId);
    return source
      ? resolveEntityListFieldOptions(source, entities).map(({ id, name }) => ({
          value: id,
          label: name,
        }))
      : [];
  }
  return getEntityFieldOptions(
    owner.fields.filter((field) => {
      if (slot.kind === "number")
        return (
          getEntityFieldValueKind(owner, field, entities) === "number" ||
          field.type === "text"
        );
      if (slot.kind === "relation")
        return (
          field.type === "relation" &&
          !field.relationMultiple &&
          getEntityRelationTargetId(field) ===
            (slot.section === "stage"
              ? settings.contractEntityId
              : settings.dealEntityId)
        );
      if (slot.kind === "list")
        return field.type === "list" && !field.listMultiple;
      return field.type === "datetime";
    }),
  );
}

export function getPaymentBinding(
  settings: ContractPaymentSettings,
  slot: StagePaymentBinding,
) {
  switch (slot.section) {
    case "stage":
      return settings.stage[slot.key];
    case "contract":
      return settings.contract[slot.key];
    case "order":
      return settings.order[slot.key];
    case "details":
      return settings.details[slot.key];
  }
}
