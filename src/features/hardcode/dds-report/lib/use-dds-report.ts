import { useEffect, useMemo, useState } from "react";
import type { Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { notifyError } from "@/shared/lib/notify";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import {
  ddsReportViewer,
  fetchDdsReport,
  fetchDdsReportCatalogs,
} from "../api/report-api";
import {
  buildDdsReportColumns,
  buildDdsReportPeriods,
  ddsReportDefaultWindow,
  extendDdsReportWindow,
  isDdsReportScale,
  toDdsReportPeriodInput,
  type DdsReportColumn,
  type DdsReportPeriod,
  type DdsReportWindow,
} from "../model/periods";
import {
  buildDdsReportRows,
  visibleDdsReportRows,
  type DdsReportMovementOptions,
  type DdsReportRow,
} from "../model/rows";
import {
  DDS_REPORT_SCALES,
  EMPTY_DDS_REPORT,
  EMPTY_DDS_REPORT_CATALOGS,
  type DdsReportCatalogs,
  type DdsReportData,
  type DdsReportFilter,
  type DdsReportScale,
} from "../model/types";

const STORAGE_KEY = "dds-report:v1";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What the report keeps between visits: the view and the filters. */
type DdsReportState = {
  scale: DdsReportScale;
  windows: Record<DdsReportScale, DdsReportWindow>;
  filter: DdsReportFilter;
  /** Rows whose collapsed state differs from the initial one. */
  toggled: string[];
};

function defaultState(): DdsReportState {
  return {
    scale: "month",
    windows: {
      day: ddsReportDefaultWindow("day"),
      week: ddsReportDefaultWindow("week"),
      month: ddsReportDefaultWindow("month"),
      year: ddsReportDefaultWindow("year"),
    },
    filter: { dateFrom: null, dateTo: null, walletIds: [], legalIds: [] },
    toggled: [],
  };
}

function parseIds(arrayValue: unknown, legacySingle: unknown): string[] {
  if (Array.isArray(arrayValue)) {
    return [
      ...new Set(
        arrayValue.filter(
          (item): item is string =>
            typeof item === "string" && item.trim() !== "",
        ),
      ),
    ];
  }
  if (typeof legacySingle === "string" && legacySingle.trim() !== "") {
    return [legacySingle.trim()];
  }
  return [];
}

function parseState(value: unknown): DdsReportState | null {
  if (!value || typeof value !== "object") return null;
  const stored = value as Partial<Record<keyof DdsReportState, unknown>>;
  const base = defaultState();
  if (!isDdsReportScale(stored.scale)) return null;

  const windows = { ...base.windows };
  if (stored.windows && typeof stored.windows === "object") {
    const storedWindows = stored.windows as Partial<
      Record<DdsReportScale, Partial<DdsReportWindow>>
    >;
    for (const scale of DDS_REPORT_SCALES) {
      const defaultWindow = base.windows[scale];
      const before = storedWindows[scale]?.before;
      const after = storedWindows[scale]?.after;
      windows[scale] = {
        before:
          typeof before === "number" && before >= defaultWindow.before
            ? before
            : defaultWindow.before,
        after:
          typeof after === "number" && after >= defaultWindow.after
            ? after
            : defaultWindow.after,
      };
    }
  }

  const filter = (stored.filter ?? {}) as Record<string, unknown>;
  const date = (value: unknown) =>
    typeof value === "string" && ISO_DATE.test(value) ? value : null;
  const dateFrom = date(filter.dateFrom);
  const dateTo = date(filter.dateTo);

  return {
    scale: stored.scale,
    windows,
    filter: {
      // A range needs both ends in order.
      dateFrom: dateFrom && dateTo && dateFrom <= dateTo ? dateFrom : null,
      dateTo: dateFrom && dateTo && dateFrom <= dateTo ? dateTo : null,
      walletIds: parseIds(filter.walletIds, filter.walletId),
      legalIds: parseIds(filter.legalIds, filter.legalId),
    },
    toggled: Array.isArray(stored.toggled)
      ? stored.toggled.filter((key): key is string => typeof key === "string")
      : [],
  };
}

const NO_MOVEMENT_OPTIONS: DdsReportMovementOptions = {
  income: null,
  expense: null,
};

/** Everyone reads the same report: one toast per failed attempt. */
let reportedError: unknown;

export type UseDdsReportResult = {
  scale: DdsReportScale;
  setScale: (scale: DdsReportScale) => void;
  /** The window differs from the default one — «Сегодня» brings it back. */
  windowExtended: boolean;
  extend: (side: "before" | "after") => void;
  resetWindow: () => void;
  filter: DdsReportFilter;
  patchFilter: (patch: Partial<DdsReportFilter>) => void;
  /** A date range is set: the periods are clipped and summed up. */
  hasRange: boolean;
  periods: DdsReportPeriod[];
  columns: DdsReportColumn[];
  /** The rows to draw: those under a collapsed one are left out. */
  rows: DdsReportRow[];
  /** Every row of the report regardless of collapse state (for Excel export). */
  allRows: DdsReportRow[];
  catalogs: DdsReportCatalogs;
  loading: boolean;
  /** The read of the report or the catalogs failed: the view shows it. */
  error: unknown;
  reload: () => void;
  isCollapsed: (row: DdsReportRow) => boolean;
  toggleRow: (key: string) => void;
  /** The operations among `recordIds` the report counts with a minus. */
  negativeIds: (recordIds: readonly string[]) => string[];
};

/**
 * State and data of the DDS report. The periods follow the scale, the window
 * and the date range; the server sums every figure for them in one read.
 * `entity` is the change signal: its identity changes whenever one of its
 * records does, which re-reads the report after an edit.
 */
export function useDdsReport(entity: Entity): UseDdsReportResult {
  const [state, setState] = useLocalStorageState<DdsReportState>(
    STORAGE_KEY,
    parseState,
    defaultState(),
  );
  const [version, setVersion] = useState(0);

  const { scale, filter } = state;
  const { dateFrom, dateTo, walletIds, legalIds } = filter;
  const walletKey = JSON.stringify(walletIds);
  const legalKey = JSON.stringify(legalIds);
  const hasRange = dateFrom != null && dateTo != null;
  const range = useMemo(
    () => (dateFrom && dateTo ? { from: dateFrom, to: dateTo } : null),
    [dateFrom, dateTo],
  );

  const periods = useMemo(
    () => buildDdsReportPeriods(scale, state.windows[scale], range),
    [scale, state.windows, range],
  );
  const columns = useMemo(
    () => buildDdsReportColumns(periods, hasRange),
    [periods, hasRange],
  );
  const periodInput = useMemo(() => toDdsReportPeriodInput(periods), [periods]);

  const dataValue = useAsyncValue(async () => {
    // Re-read when an operation changes (`entity` gets a new identity) and
    // on «Обновить»; the catalogs come along, so names never lag behind.
    void entity;
    void version;
    const viewer = ddsReportViewer();
    const [catalogs, report] = await Promise.all([
      fetchDdsReportCatalogs(viewer),
      fetchDdsReport(
        viewer,
        {
          walletIds: JSON.parse(walletKey) as string[],
          legalIds: JSON.parse(legalKey) as string[],
        },
        periodInput,
      ),
    ]);
    return { catalogs, report };
  }, [entity, version, walletKey, legalKey, periodInput]);
  const settingsValue = useAsyncValue(loadDdsSettings, []);

  // A failed read stays on the page as an alert instead of falling out of
  // React (there is no error boundary above the view). Every attempt is
  // announced once — the «Подробнее» holds the technical error.
  useEffect(() => {
    if (dataValue.status !== "error" || reportedError === dataValue.error) {
      return;
    }
    reportedError = dataValue.error;
    notifyError("Не удалось загрузить отчёт ДДС", dataValue.error);
  }, [dataValue]);
  const error = dataValue.status === "error" ? dataValue.error : null;

  const report: DdsReportData =
    dataValue.status === "ready" ? dataValue.value.report : EMPTY_DDS_REPORT;
  const catalogs: DdsReportCatalogs =
    dataValue.status === "ready"
      ? dataValue.value.catalogs
      : EMPTY_DDS_REPORT_CATALOGS;
  const loading = dataValue.status === "loading";

  const settings =
    settingsValue.status === "ready" ? settingsValue.value : null;
  const movementOptions = useMemo<DdsReportMovementOptions>(
    () =>
      settings
        ? {
            income: settings.operations.movementIncomeOption,
            expense: settings.operations.movementExpenseOption,
          }
        : NO_MOVEMENT_OPTIONS,
    [settings],
  );

  const allRows = useMemo(
    () =>
      buildDdsReportRows({ report, catalogs, columns, scale, movementOptions }),
    [report, catalogs, columns, scale, movementOptions],
  );
  const { toggled } = state;
  const rows = useMemo(
    () =>
      visibleDdsReportRows(allRows, (row) =>
        toggled.includes(row.key) ? !row.collapsed : row.collapsed,
      ),
    [allRows, toggled],
  );

  function patch(next: Partial<DdsReportState>) {
    setState({ ...state, ...next });
  }

  return {
    scale,
    setScale: (next) => patch({ scale: next }),
    windowExtended:
      state.windows[scale].before !== ddsReportDefaultWindow(scale).before ||
      state.windows[scale].after !== ddsReportDefaultWindow(scale).after,
    extend: (side) =>
      patch({
        windows: {
          ...state.windows,
          [scale]: extendDdsReportWindow(scale, state.windows[scale], side),
        },
      }),
    resetWindow: () =>
      patch({
        windows: { ...state.windows, [scale]: ddsReportDefaultWindow(scale) },
      }),
    filter,
    patchFilter: (next) => patch({ filter: { ...filter, ...next } }),
    hasRange,
    periods,
    columns,
    rows,
    allRows,
    catalogs,
    loading,
    error,
    reload: () => setVersion((current) => current + 1),
    isCollapsed: (row) =>
      state.toggled.includes(row.key) ? !row.collapsed : row.collapsed,
    toggleRow: (key) =>
      patch({
        toggled: state.toggled.includes(key)
          ? state.toggled.filter((item) => item !== key)
          : [...state.toggled, key],
      }),
    negativeIds: (recordIds) =>
      recordIds.filter((id) => report.refundIds.includes(id)),
  };
}
