import {
  getTimelineRowTargetEntity,
  type Entity,
  type EntityTimelineSetup,
} from "@/entities/entity";
import type { DealCardSources } from "../deal-card/match";
import type { ContractPaymentSettings } from "../deal-card/model/contract-payment-settings";

export { findNamedField, findRelationTo } from "../deal-card/match";

export type PaymentCalendarSources = Pick<
  DealCardSources,
  "deal" | "contract" | "stage" | "dds" | "article"
> & {
  settings: ContractPaymentSettings;
  details: Entity | null;
  legal: Entity | null;
  counterparty: Entity | null;
  request: Entity | null;
  payment: Entity | null;
};

export function getCalendarArticleGroupField(
  dds: Entity,
  article: Entity | null,
  setup: EntityTimelineSetup | null,
  entities: readonly Entity[],
) {
  const field = setup?.groupField ?? null;
  return article &&
    getTimelineRowTargetEntity(dds, field, entities)?.id === article.id
    ? field
    : null;
}

export function resolvePaymentCalendarSources(
  entities: readonly Entity[],
  settings: ContractPaymentSettings | null,
): PaymentCalendarSources | null {
  if (!settings) return null;
  const entity = (id: string) =>
    entities.find((item) => item.id === id) ?? null;
  const deal = entity(settings.dealEntityId);
  if (!deal) return null;
  return {
    settings,
    deal,
    contract: entity(settings.contractEntityId),
    stage: entity(settings.stageEntityId),
    details: entity(settings.detailsEntityId),
    dds: entity(settings.ddsEntityId),
    article: entity(settings.articleEntityId),
    legal: entity(settings.legalEntityId),
    counterparty: entity(settings.counterpartyEntityId),
    request: entity(settings.requestEntityId ?? ""),
    payment: entity(settings.paymentEntityId ?? ""),
  };
}

export function listPaymentCalendarSourceIds(
  sources: PaymentCalendarSources,
): string[] {
  return [
    sources.deal,
    sources.contract,
    sources.stage,
    sources.details,
    sources.dds,
    sources.article,
    sources.legal,
    sources.counterparty,
    sources.request,
    sources.payment,
  ]
    .filter((entity): entity is Entity => entity != null)
    .map((entity) => entity.id);
}

/** Names of the entities the calendar still needs, for the empty state. */
export function listMissingPaymentCalendarSources(
  sources: PaymentCalendarSources | null,
): string[] {
  const missing: string[] = [];
  if (!sources) return ["Привязки источников платежного календаря"];
  if (!sources?.contract) missing.push("Договоры");
  if (!sources?.stage) missing.push("Этапы по договору");
  if (!sources.details) missing.push("Детали оплаты");
  if (!sources?.dds) missing.push("ДДС");
  return missing;
}
