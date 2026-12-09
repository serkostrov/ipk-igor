import { useMemo, useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { readVisibleEntityRecords, scopeValueContext } from "@/entities/access";
import { useNow } from "@/shared/hooks/use-now";
import { toProjectIsoDate } from "@/shared/lib/datetime";
import {
  getWorkCalendarConfig,
  subscribeWorkCalendarConfig,
} from "@/entities/work-calendar";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  validatePaymentCalendarSettings,
  type PaymentSettingsIssue,
} from "../model/payment-settings-validation";
import {
  getRecordPrimeVersion,
  useEntityConfig,
  useEntityValueContext,
  usePageRecordScope,
} from "@/entities/entity";
import {
  listPaymentCalendarSourceIds,
  resolvePaymentCalendarSources,
  type PaymentCalendarSources,
} from "../match";
import {
  collectPaymentCalendarData,
  collectPaymentCalendarStages,
} from "../model/collect";
import { buildPaymentCalendar } from "../model/schedule";
import type { PaymentCalendar } from "../model/types";
import {
  useManualReceiptIds,
  usePaymentAllocations,
} from "./use-payment-allocations";
import { usePaymentCalendarFact } from "./use-payment-calendar-fact";

export type PaymentCalendarState = {
  sources: PaymentCalendarSources | null;
  ready: boolean;
  calendar: PaymentCalendar | null;
  today: string;
  loadingSettings: boolean;
  configIssues: PaymentSettingsIssue[];
  /** Effective visible DDS record IDs from `dds_registry_rows`, or null on fallback. */
  effectiveDdsIds: ReadonlySet<string> | null;
  /** True when `dds_settings.operations.status` defines conducted fact on the server. */
  hasStatusField: boolean;
};

/** Loads the entities the calendar reads and derives plan vs. fact rows. */
export function usePaymentCalendar(): PaymentCalendarState {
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
  const configIssues = useMemo(
    () =>
      settings.status === "ready" && settings.value
        ? validatePaymentCalendarSettings(settings.value, entities)
        : [],
    [entities, settings],
  );
  const sources = useMemo(
    () =>
      resolvePaymentCalendarSources(
        entities,
        settings.status === "ready" ? settings.value : null,
      ),
    [entities, settings],
  );
  const sourceIds = useMemo(
    () => (sources ? listPaymentCalendarSourceIds(sources) : []),
    [sources],
  );
  const { ready: recordsReady } = usePageRecordScope(sourceIds);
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
  const allocations = usePaymentAllocations();
  const manual = useManualReceiptIds();
  const serverFact = usePaymentCalendarFact(
    sources?.dds ?? null,
    Boolean(sources?.dds),
  );
  const manualReceiptIds = manual.status === "ready" ? manual.value : null;
  const allocationList =
    allocations.status === "ready" ? allocations.value : null;
  const factReady = !sources?.dds || serverFact.status === "ready";
  const resolvedServerFact =
    serverFact.status === "ready" ? serverFact.value : null;
  const ready =
    recordsReady &&
    factReady &&
    allocationList != null &&
    scoped != null &&
    manualReceiptIds != null;
  const today = toProjectIsoDate(new Date(useNow(60_000)));

  // Relation targets not kept in the store are primed into `ctx` in place
  // (same object), so the prime version is what signals "labels resolved".
  const primeVersion = getRecordPrimeVersion();
  // Plan dates use the work calendar + Russian production calendar.
  const workCalendar = useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarConfig,
    getWorkCalendarConfig,
  );

  const calendar = useMemo(() => {
    if (!sources || !ready || !scoped) {
      return { sources, ready, calendar: null, today };
    }
    const { stages, receipts } = resolvedServerFact
      ? {
          stages: collectPaymentCalendarStages(scoped, sources),
          receipts: resolvedServerFact.receipts,
        }
      : collectPaymentCalendarData(scoped, sources);
    return {
      sources,
      ready,
      calendar: buildPaymentCalendar({
        stages,
        receipts,
        allocations: allocationList,
        manualReceiptIds,
        today,
        requireDateUpToToday: resolvedServerFact
          ? !resolvedServerFact.hasStatusField
          : true,
      }),
      today,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- primeVersion re-runs the read after async priming
  }, [
    scoped,
    sources,
    ready,
    allocationList,
    manualReceiptIds,
    today,
    primeVersion,
    workCalendar,
    resolvedServerFact,
  ]);
  if (visibleIds.status === "error") throw visibleIds.error;
  if (settings.status === "error") throw settings.error;
  if (allocations.status === "error") throw allocations.error;
  if (manual.status === "error") throw manual.error;
  if (serverFact.status === "error") throw serverFact.error;
  return {
    ...calendar,
    loadingSettings: settings.status === "loading",
    configIssues,
    effectiveDdsIds: resolvedServerFact?.effectiveIds ?? null,
    hasStatusField: resolvedServerFact?.hasStatusField ?? false,
  };
}
