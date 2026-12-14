import { useEffect, useMemo, useState } from "react";
import { useEntityConfig } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  ReportCellRecordsDialog,
  type ReportCellRecords,
} from "@/pages/entity/ui/ReportCellRecordsDialog";
import { DdsMultiFilterSelect } from "../../dds/ui/DdsFilterSelect";
import { useDdsDashboard } from "../lib/use-dds-dashboard";
import { useOpiuDashboard } from "../lib/use-opiu-dashboard";
import { loadDdsSettings, validateDdsSettings } from "../api/dds-settings-api";
import {
  financeDashboardQuickYears,
  financeDashboardYearRange,
  loadPersistedFinanceDashboardSearch,
  localIsoDate,
  monthEndFromIso,
  monthEndIso,
  monthStartFromIso,
  monthStartIso,
  savePersistedFinanceDashboardSearch,
} from "../model/period";
import type {
  DashboardBalanceView,
  FinanceDashboardStructureItem,
  FinanceDashboardTab,
} from "../model/types";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { DdsDashboardContent } from "./dds/DdsDashboardContent";
import { LusDashboardStub } from "./lus/LusDashboardStub";
import { OpiuDashboardContent } from "./opiu/OpiuDashboardContent";
import { OpiuHistoricalStub } from "./stubs/OpiuHistoricalStub";

const DASHBOARD_STATE_STORAGE_KEY = "finance-dashboards:state:v1";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_TABS: readonly FinanceDashboardTab[] = [
  "dds",
  "lus",
  "lus-historical",
  "opiu",
  "opiu-historical",
];

type PersistedDashboardState = {
  tab: FinanceDashboardTab;
  dateFrom: string;
  dateTo: string;
  selectedLegalIds: string[];
  selectedWalletIds: string[];
  selectedProjectIds: string[];
  opiuLegalIds: string[];
  lusProjectFilter: "all" | "won";
  balanceView: DashboardBalanceView;
};

function defaultDashboardState(): PersistedDashboardState {
  const now = new Date();
  const persisted = loadPersistedFinanceDashboardSearch();
  return {
    tab: "dds",
    dateFrom: persisted.dateFrom ?? monthStartIso(now),
    dateTo: persisted.dateTo ?? monthEndIso(now),
    selectedLegalIds: [],
    selectedWalletIds: [],
    selectedProjectIds: [],
    opiuLegalIds: [],
    lusProjectFilter: "all",
    balanceView: "withCredit",
  };
}

function parseIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string =>
          typeof item === "string" && item.trim() !== "",
      ),
    ),
  ];
}

function parseDashboardState(value: unknown): PersistedDashboardState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Record<keyof PersistedDashboardState, unknown>>;
  const fallback = defaultDashboardState();
  const tab =
    typeof raw.tab === "string" &&
    (VALID_TABS as readonly string[]).includes(raw.tab)
      ? (raw.tab as FinanceDashboardTab)
      : fallback.tab;
  const dateFrom =
    typeof raw.dateFrom === "string" && ISO_DATE.test(raw.dateFrom)
      ? raw.dateFrom
      : fallback.dateFrom;
  const dateTo =
    typeof raw.dateTo === "string" && ISO_DATE.test(raw.dateTo)
      ? raw.dateTo
      : fallback.dateTo;
  return {
    tab,
    dateFrom,
    dateTo,
    selectedLegalIds: parseIds(raw.selectedLegalIds),
    selectedWalletIds: parseIds(raw.selectedWalletIds),
    selectedProjectIds: parseIds(raw.selectedProjectIds),
    opiuLegalIds: parseIds(raw.opiuLegalIds),
    lusProjectFilter: raw.lusProjectFilter === "won" ? "won" : "all",
    balanceView: raw.balanceView === "own" ? "own" : "withCredit",
  };
}

export function FinanceDashboardsPage() {
  const now = useMemo(() => new Date(), []);
  const [state, setState] = useLocalStorageState<PersistedDashboardState>(
    DASHBOARD_STATE_STORAGE_KEY,
    parseDashboardState,
    defaultDashboardState(),
  );
  const {
    tab,
    dateFrom,
    dateTo,
    selectedLegalIds,
    selectedWalletIds,
    selectedProjectIds,
    opiuLegalIds,
    lusProjectFilter,
    balanceView,
  } = state;

  const isHistoricalOpiu = tab === "opiu-historical";
  const isPeriodValid = !!dateFrom && !!dateTo && dateFrom <= dateTo;
  const quickYears = useMemo(() => financeDashboardQuickYears(now), [now]);

  useEffect(() => {
    savePersistedFinanceDashboardSearch({ dateFrom, dateTo });
  }, [dateFrom, dateTo]);

  function patchState(patch: Partial<PersistedDashboardState>) {
    setState((prev) => ({ ...prev, ...patch }));
  }

  function selectTab(next: FinanceDashboardTab) {
    setState((prev) => ({
      ...prev,
      tab: next,
      dateFrom:
        next === "opiu-historical"
          ? monthStartFromIso(prev.dateFrom)
          : prev.dateFrom,
      dateTo:
        next === "opiu-historical" ? monthEndFromIso(prev.dateTo) : prev.dateTo,
    }));
  }

  const dds = useDdsDashboard({
    dateFrom,
    dateTo,
    selectedLegalIds,
    selectedWalletIds,
    selectedProjectIds,
    balanceView,
  });

  // The operations entity behind the dashboard: the drill-down dialog loads
  // its records by ids and opens the record card from the list.
  const { entities } = useEntityConfig();
  const ddsSetup = useAsyncValue(() => loadDdsSettings(), []);
  const ddsEntity = useMemo(() => {
    if (ddsSetup.status !== "ready") return null;
    const entityId = ddsSetup.value?.operations?.entityId;
    return entityId
      ? (entities.find((entity) => entity.id === entityId) ?? null)
      : null;
  }, [entities, ddsSetup]);
  const [selectedStructureItem, setSelectedStructureItem] = useState<{
    item: FinanceDashboardStructureItem;
    side: "receipts" | "outflows";
  } | null>(null);
  const structureCell = useMemo<ReportCellRecords | null>(() => {
    if (!selectedStructureItem) return null;
    const amounts = new Map(
      selectedStructureItem.item.operations.map(
        ({ id, amount }) => [id, amount] as const,
      ),
    );
    return {
      recordIds: Array.from(amounts.keys()),
      title: `${
        selectedStructureItem.side === "receipts"
          ? "Структура прихода"
          : "Структура расхода"
      } — ${selectedStructureItem.item.name}`,
      cellLabel: `${formatDateDisplay(dateFrom)} — ${formatDateDisplay(dateTo)}`,
      amounts,
    };
  }, [selectedStructureItem, dateFrom, dateTo]);

  const visibleDdsWallets = useMemo(() => {
    if (selectedLegalIds.length === 0) return dds.wallets;
    const legalSet = new Set(selectedLegalIds);
    return dds.wallets.filter(
      (wallet) =>
        wallet.legalEntityId != null && legalSet.has(wallet.legalEntityId),
    );
  }, [dds.wallets, selectedLegalIds]);

  const opiu = useOpiuDashboard({
    dateFrom,
    dateTo,
    selectedLegalIds: opiuLegalIds,
    enabled: tab === "opiu" && isPeriodValid,
  });

  // DDS + OPIU share dds_settings: a broken ref (deleted field / record / entity)
  // makes the aggregates unreliable, so hide the charts/tables behind an error.
  const configIssues = useAsyncValue(() => validateDdsSettings(), []);
  const configBroken =
    configIssues.status === "ready" && configIssues.value.length > 0;

  const ddsMissing: string[] = [];
  if (!dds.hasDdsEntity) ddsMissing.push("ДДС");
  if (!dds.hasArticlesEntity) ddsMissing.push("Статьи ДДС");
  if (!dds.hasWalletsEntity) ddsMissing.push("Кошельки");

  const opiuMissing: string[] = [];
  if (!opiu.hasActsEntity) opiuMissing.push("Акты");
  if (!opiu.hasDdsEntity) opiuMissing.push("ДДС");
  if (!opiu.hasArticlesEntity) opiuMissing.push("Статьи ДДС");

  const periodValue = { start: dateFrom, end: dateTo };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-6">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Дашборды</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Финансовый отдел · {localIsoDate()}
          </p>
        </div>
      </div>

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (
            value === "dds" ||
            value === "lus" ||
            value === "lus-historical" ||
            value === "opiu" ||
            value === "opiu-historical"
          ) {
            selectTab(value);
          }
        }}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
      >
        <div className="flex shrink-0 flex-wrap items-end gap-3">
          <TabsList className="h-9">
            <TabsTrigger value="dds" className="text-xs">
              ДДС
            </TabsTrigger>
            <TabsTrigger value="lus" className="text-xs">
              ЛУС
            </TabsTrigger>
            <TabsTrigger value="lus-historical" className="text-xs">
              ЛУС (ист.)
            </TabsTrigger>
            <TabsTrigger value="opiu" className="text-xs">
              ОПиУ
            </TabsTrigger>
            <TabsTrigger value="opiu-historical" className="text-xs">
              ОПиУ (ист.)
            </TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap items-end gap-2">
            {isHistoricalOpiu || tab === "opiu" ? (
              <>
                <MonthInput
                  label="Начальный месяц"
                  value={dateFrom}
                  onChange={(value) =>
                    patchState({ dateFrom: monthStartFromIso(value) })
                  }
                />
                <MonthInput
                  label="Конечный месяц"
                  value={dateTo}
                  onChange={(value) =>
                    patchState({ dateTo: monthEndFromIso(value) })
                  }
                />
                {tab === "opiu" ? (
                  <>
                    <div className="grid gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        Год
                      </span>
                      <div className="flex h-9 items-center gap-1 rounded-md border border-border bg-muted/20 p-1">
                        {quickYears.map((year) => {
                          const range = financeDashboardYearRange(year);
                          const active =
                            dateFrom === range.dateFrom &&
                            dateTo === range.dateTo;
                          return (
                            <Button
                              key={year}
                              type="button"
                              variant={active ? "secondary" : "ghost"}
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() =>
                                patchState({
                                  dateFrom: range.dateFrom,
                                  dateTo: range.dateTo,
                                })
                              }
                            >
                              {year}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                    {opiu.legalEntities.length > 1 ? (
                      <DashboardMultiFilter
                        label="Юрлицо"
                        allLabel="Все юрлица"
                        values={opiuLegalIds}
                        options={opiu.legalEntities}
                        onChange={(next) => patchState({ opiuLegalIds: next })}
                      />
                    ) : null}
                  </>
                ) : null}
              </>
            ) : (
              <div className="grid gap-1">
                <span className="text-[11px] text-muted-foreground">
                  Период
                </span>
                <DateRangePicker
                  value={periodValue}
                  onChange={(next) => {
                    if (!next) return;
                    patchState({ dateFrom: next.start, dateTo: next.end });
                  }}
                  aria-label="Период дашборда"
                  className="h-9 w-[240px]"
                />
              </div>
            )}

            {tab === "dds" ? (
              <>
                <DashboardMultiFilter
                  label="Юрлицо"
                  allLabel="Все юрлица"
                  values={selectedLegalIds}
                  options={dds.legalEntities}
                  onChange={(next) => patchState({ selectedLegalIds: next })}
                />
                {dds.wallets.length > 0 ? (
                  <DashboardMultiFilter
                    label="Кошелёк"
                    allLabel="Все кошельки"
                    values={selectedWalletIds}
                    options={visibleDdsWallets}
                    onChange={(next) => patchState({ selectedWalletIds: next })}
                  />
                ) : null}
                {dds.projects.length > 0 ? (
                  <DashboardMultiFilter
                    label="Проект"
                    allLabel="Все проекты"
                    values={selectedProjectIds}
                    options={dds.projects}
                    onChange={(next) =>
                      patchState({ selectedProjectIds: next })
                    }
                  />
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto pr-1">
          <TabsContent value="dds" className="mt-0">
            {configBroken ? (
              <Alert title="Дашборд недоступен">
                Настройки ДДС содержат ошибки — сводные таблицы и графики
                скрыты, чтобы не показывать неверные данные. Исправьте их в
                разделе «Настройки → ДДС».
              </Alert>
            ) : (
              <DdsDashboardContent
                data={dds.data}
                balanceView={balanceView}
                onBalanceViewChange={(next) =>
                  patchState({ balanceView: next })
                }
                isPeriodValid={isPeriodValid}
                missingEntities={ddsMissing}
                onSelectStructureItem={(item, side) =>
                  setSelectedStructureItem({ item, side })
                }
              />
            )}
          </TabsContent>
          <TabsContent value="lus" className="mt-0">
            <LusDashboardStub
              projectFilter={lusProjectFilter}
              onProjectFilterChange={(next) =>
                patchState({ lusProjectFilter: next })
              }
            />
          </TabsContent>
          <TabsContent value="lus-historical" className="mt-0">
            <LusDashboardStub
              historical
              projectFilter={lusProjectFilter}
              onProjectFilterChange={(next) =>
                patchState({ lusProjectFilter: next })
              }
            />
          </TabsContent>
          <TabsContent value="opiu" className="mt-0">
            {configBroken ? (
              <Alert title="Дашборд недоступен">
                Настройки ДДС содержат ошибки — сводные таблицы и графики
                скрыты, чтобы не показывать неверные данные. Исправьте их в
                разделе «Настройки → ДДС».
              </Alert>
            ) : (
              <OpiuDashboardContent
                report={opiu.report}
                monthly={opiu.monthly}
                profitComparison={opiu.profitComparison}
                expenseBlocks={opiu.expenseBlocks}
                isPeriodValid={isPeriodValid}
                missingEntities={opiuMissing}
              />
            )}
          </TabsContent>
          <TabsContent value="opiu-historical" className="mt-0">
            <OpiuHistoricalStub />
          </TabsContent>
        </div>
      </Tabs>

      {ddsEntity ? (
        <ReportCellRecordsDialog
          entity={ddsEntity}
          cell={structureCell}
          onClose={() => setSelectedStructureItem(null)}
        />
      ) : null}
    </div>
  );
}

function MonthInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1 text-[11px] text-muted-foreground">
      {label}
      <input
        type="month"
        value={value.slice(0, 7)}
        onChange={(event) => {
          if (event.target.value) onChange(`${event.target.value}-01`);
        }}
        className="h-9 w-[150px] rounded-md border border-border bg-background px-2 text-xs text-foreground"
      />
    </label>
  );
}

function DashboardMultiFilter({
  label,
  allLabel,
  values,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  values: readonly string[];
  options: Array<{ id: string; name: string }>;
  onChange: (values: string[]) => void;
}) {
  return (
    <div className="grid gap-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <DdsMultiFilterSelect
        label={label}
        allLabel={allLabel}
        showLabelPrefix={false}
        values={values}
        options={options}
        onChange={onChange}
        className="w-[180px]"
        triggerClassName="h-9"
      />
    </div>
  );
}
