import { useEffect, useRef } from "react";
import {
  isTkpAnalysisEntity,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isDealsEntity } from "../../deal-card/match";
import { fetchTkpPriceRevisions } from "../../tkp-commercial/api/price-revisions-api";
import { isLeadsEntity } from "../model/lead-match";
import {
  ensureHostFinanceFromLinkedTkp,
  extractTkpFinanceIndicators,
} from "./sync-tkp-finance-indicators";

/**
 * Once per Deal/Lead card open: fill empty planned cost/hours from the linked TKP.
 */
export function useEnsureTkpFinanceIndicators(
  entity: Entity,
  record: EntityRecord,
): void {
  const { entities } = useEntityConfig();
  const ranKey = useRef<string>("");

  useEffect(() => {
    const enabled = isDealsEntity(entity) || isLeadsEntity(entity);
    if (!enabled) return;
    const key = `${entity.id}:${record.id}`;
    if (ranKey.current === key) return;
    ranKey.current = key;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          await ensureHostFinanceFromLinkedTkp({
            hostEntity: entity,
            hostRecord: record,
            entities,
            loadLatestIndicators: async (tkpEntity, tkpRecord) => {
              if (!isTkpAnalysisEntity(tkpEntity)) return null;
              const revisions = await fetchTkpPriceRevisions(
                tkpEntity.id,
                tkpRecord.id,
              );
              const latest = revisions[0];
              if (!latest) return null;
              return extractTkpFinanceIndicators({
                gipCalculation: latest.gipCalculation,
                commercial: latest.calculation,
              });
            },
          });
        } catch (error) {
          console.error("[tkp] ensure finance indicators failed", error);
        }
        if (cancelled) return;
      })();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [entity, entities, record]);
}
