import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  useEntityConfig,
  type Entity,
  type EntityTab,
} from "@/entities/entity";
import { usePaymentAllocations } from "../../payment-calendar/lib/use-payment-allocations";
import { usePaymentCalendar } from "../../payment-calendar/lib/use-payment-calendar";
import type { PlanLinkItem } from "../../payment-calendar/model/plan-links";
import {
  collectStageReceiptIds,
  stageReceiptCreatePreset,
} from "../../payment-calendar/model/stage-receipts";
import { findRelationTo } from "../match";
import {
  configuredField,
  loadContractPaymentSettings,
} from "../model/contract-payment-settings";
import { STAGE_PAYMENTS_HARDCODE_TAB_ID } from "../model/stage-payments-tab";

/**
 * Relation on ДДС that stores this stage — settings binding first, then
 * name/target match (same idea as the deal → ДДС tab).
 */
export function resolveStageDdsLinkField(
  dds: Entity,
  stageEntity: Entity,
  stageFieldId: string | undefined,
) {
  const configured = configuredField(dds, stageFieldId);
  if (configured) return configured;
  return findRelationTo(dds, stageEntity, ["Этап по договору", "Этап"]);
}

function createStageDdsTab(
  ddsId: string,
  parentLinkFieldId: string | null,
): EntityTab {
  return {
    id: `${STAGE_PAYMENTS_HARDCODE_TAB_ID}-dds`,
    name: "Поступления",
    locked: true,
    kind: "entity",
    linkedEntityId: ddsId,
    parentLinkFieldId,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
  };
}

/**
 * DDS target for the stage «Платежи» tab.
 * Receipts come from the payment calendar (allocations / auto-match) and,
 * when configured, from the direct stage relation on ДДС — same records, not copies.
 */
export function useStagePaymentsDds(
  stageEntity: Entity,
  stageRecordId: string,
) {
  const { entities } = useEntityConfig();
  const settings = useAsyncValue(loadContractPaymentSettings, []);
  const {
    calendar,
    ready: calendarReady,
    sources,
    today,
  } = usePaymentCalendar();
  const allocations = usePaymentAllocations();

  const dds = useMemo(() => {
    if (settings.status !== "ready" || !settings.value) return null;
    return (
      entities.find((item) => item.id === settings.value!.ddsEntityId) ?? null
    );
  }, [entities, settings]);

  const stageLink = useMemo(() => {
    if (!dds || settings.status !== "ready") return null;
    return resolveStageDdsLinkField(
      dds,
      stageEntity,
      settings.value?.dds.stage,
    );
  }, [dds, settings, stageEntity]);

  const receiptIds = useMemo(() => {
    const ids = new Set<string>();
    if (calendar) {
      for (const id of collectStageReceiptIds(calendar, stageRecordId)) {
        ids.add(id);
      }
    }
    if (allocations.status === "ready") {
      for (const item of allocations.value) {
        if (item.stageId === stageRecordId) ids.add(item.ddsRecordId);
      }
    }
    return [...ids];
  }, [allocations, calendar, stageRecordId]);

  const createPreset = useMemo(() => {
    if (!dds || !sources || !calendar) {
      return {
        values: {} as Record<string, string>,
        planLinks: [] as PlanLinkItem[],
      };
    }
    return stageReceiptCreatePreset(
      dds,
      sources,
      calendar,
      stageRecordId,
      today,
    );
  }, [calendar, dds, sources, stageRecordId, today]);

  const ddsTab = useMemo(
    () => (dds ? createStageDdsTab(dds.id, stageLink?.id ?? null) : null),
    [dds, stageLink],
  );

  return {
    ready: settings.status === "ready" && calendarReady,
    dds,
    ddsTab,
    stageLink,
    receiptIds,
    createPresetValues: createPreset.values,
    createPresetPlanLinks: createPreset.planLinks,
  };
}
