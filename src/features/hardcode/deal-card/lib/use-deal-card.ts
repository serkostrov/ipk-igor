import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  useEntityConfig,
  useErDisplayValueContext,
  useErUid,
  useRecordChanges,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  dealCardKeys,
  registerDealCardInvalidationRules,
} from "../api/deal-card-query";
import { fetchDealCardRecords } from "../api/deal-card-records";
import {
  listDealCardSourceIds,
  resolveDealCardSources,
  type DealCardSources,
} from "../match";
import { buildDealCardView, type DealCardView } from "../model/deal-card-view";
import { collectDealCardData, type DealCardData } from "../model/deal-data";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../model/contract-payment-settings";

export type DealCardState =
  | { ready: false; sources: DealCardSources }
  | {
      ready: true;
      sources: DealCardSources;
      data: DealCardData;
      view: DealCardView;
      /** Version of the deal record the card was read at (optimistic edit). */
      dealUpdatedAt: string | null;
    };

/**
 * Reads the records linked to the deal from the server and derives the card
 * view model. While mounted, a change of a source record re-reads it.
 */
export function useDealCard(entity: Entity, record: EntityRecord) {
  const { entities } = useEntityConfig();
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const sources = useMemo(
    () =>
      resolveDealCardSources(
        entity,
        entities,
        settings.status === "ready" ? settings.value : null,
      ),
    [entity, entities, settings],
  );

  const entityIds = useMemo(
    () => [sources.deal.id, ...listDealCardSourceIds(sources)],
    [sources],
  );
  useEffect(() => {
    registerDealCardInvalidationRules(entityIds);
  }, [entityIds]);
  useRecordChanges(
    useMemo(
      () =>
        entityIds.map((entityId) => ({ kind: "records" as const, entityId })),
      [entityIds],
    ),
  );

  const uid = useErUid();
  const query = useQuery({
    queryKey: dealCardKeys.card(uid, record.id),
    queryFn: () => fetchDealCardRecords(sources, record.id),
    enabled: uid != null && settings.status === "ready",
  });
  const ctx = useErDisplayValueContext(query.data?.sources ?? null);

  const view = useMemo<DealCardState>(() => {
    if (!query.data) return { ready: false, sources };
    // The server copy carries the latest manual overrides and the version.
    const dealRecord = ctx.getRecord(sources.deal.id, record.id) ?? record;
    const data = collectDealCardData(ctx, sources, dealRecord);
    return {
      ready: true,
      sources,
      data,
      view: buildDealCardView(data),
      dealUpdatedAt: query.data.dealUpdatedAt,
    };
  }, [ctx, query.data, record, sources]);
  if (settings.status === "error") throw settings.error;
  if (query.isError) throw query.error;
  return view;
}
