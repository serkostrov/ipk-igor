import { useEffect, useRef } from "react";
import {
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isLeadsEntity } from "../tkp-review/model/lead-match";
import { ensureLeadDepartmentsFromLinkedTkp } from "./sync-lead-tkp-departments";

/**
 * Once per Lead card open: fill empty «Отделы для расчёта» from the linked TKP.
 */
export function useEnsureLeadTkpDepartments(
  entity: Entity,
  record: EntityRecord,
): void {
  const { entities } = useEntityConfig();
  const ranKey = useRef<string>("");

  useEffect(() => {
    if (!isLeadsEntity(entity)) return;
    const key = `${entity.id}:${record.id}`;
    if (ranKey.current === key) return;
    ranKey.current = key;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          await ensureLeadDepartmentsFromLinkedTkp({
            leadEntity: entity,
            leadRecord: record,
            entities,
          });
        } catch (error) {
          console.error("[tkp-gip] ensure lead departments failed", error);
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
