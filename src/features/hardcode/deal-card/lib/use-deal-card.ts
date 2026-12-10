import { useMemo, useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { readVisibleEntityRecords, scopeValueContext } from "@/entities/access";
import {
  useEntityConfig,
  useEntityValueContext,
  usePageRecordScope,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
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
    };

/** Loads the deal's related entities and derives the card view model. */
export function useDealCard(entity: Entity, record: EntityRecord) {
  const { entities } = useEntityConfig();
  const ctx = useEntityValueContext();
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
  const sourceIds = useMemo(() => listDealCardSourceIds(sources), [sources]);
  const { ready } = usePageRecordScope(sourceIds);
  const visibleIds = useAsyncValue(async () => {
    const map = new Map<string, Set<string>>();
    for (const id of sourceIds) {
      const source = entities.find((item) => item.id === id);
      if (!source) continue;
      const records = await readVisibleEntityRecords(source);
      map.set(source.id, new Set(records.map((item) => item.id)));
    }
    return map;
  }, [entities, sourceIds]);
  const scoped =
    visibleIds.status === "ready"
      ? scopeValueContext(ctx, visibleIds.value)
      : null;

  const view = useMemo<DealCardState>(() => {
    if (!ready || !scoped || settings.status === "loading")
      return { ready: false, sources };
    const data = collectDealCardData(scoped, sources, record);
    return {
      ready: true,
      sources,
      data,
      view: buildDealCardView(data),
    };
  }, [ready, scoped, sources, record, settings.status]);
  if (settings.status === "error") throw settings.error;
  if (visibleIds.status === "error") throw visibleIds.error;
  return view;
}
