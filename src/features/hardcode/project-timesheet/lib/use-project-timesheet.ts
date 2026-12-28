import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  getCurrentUserRecordId,
  getEntityDisplayName,
  useEntityConfig,
  useErUid,
  useRecordChanges,
  type ErChangeScope,
} from "@/entities/entity";
import {
  loadTimesheetSettings,
  timesheetKeys,
  timesheetSourceEntityIds,
} from "../api/timesheet-query";
import { fetchTimesheetSlices } from "../api/timesheet-rpc";
import { TIMESHEET_SETTINGS_TABLE } from "../api/timesheet-settings-api";
import { seedToRowSeed, sessionToSlice } from "../model/config";
import {
  aggregateProjectTimesheet,
  isProjectTimesheetLifecycleVisible,
  projectTimesheetMonthBounds,
  splitTimesheetSessionByMoscowDay,
} from "../model/aggregate";
import type {
  ProjectTimesheetAccessScope,
  ProjectTimesheetEntry,
  ProjectTimesheetInput,
  ProjectTimesheetPayload,
  ProjectTimesheetRowSeed,
  TimesheetColumn,
} from "../model/contracts";

export type UseProjectTimesheet = {
  data: ProjectTimesheetPayload | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  hasSource: boolean;
};

type TimesheetSlices = {
  entries: ProjectTimesheetEntry[];
  rowSeeds: ProjectTimesheetRowSeed[];
  accessScope: ProjectTimesheetAccessScope;
  columns: TimesheetColumn[];
  hasSource: boolean;
};

/** One month of the timesheet as the server returns it, split by day. */
async function readTimesheetSlices(month: string): Promise<TimesheetSlices> {
  const res = await fetchTimesheetSlices(month, {
    userId: getCurrentUserRecordId(),
  });
  if (!res.meta.hasSource) {
    return {
      entries: [],
      rowSeeds: [],
      accessScope: res.meta.accessScope,
      columns: res.meta.columns ?? [],
      hasSource: false,
    };
  }
  const bounds = projectTimesheetMonthBounds(month);
  const entries = res.sessions.flatMap((row) =>
    splitTimesheetSessionByMoscowDay(
      sessionToSlice(row, bounds.dateFrom),
      bounds,
    ),
  );
  const rowSeeds = res.seeds
    .map(seedToRowSeed)
    .filter((seed) =>
      isProjectTimesheetLifecycleVisible(
        { startDate: seed.startDate, acceptedAt: seed.acceptedAt },
        month,
      ),
    );
  return {
    entries,
    rowSeeds,
    accessScope: res.meta.accessScope,
    columns: res.meta.columns ?? [],
    hasSource: true,
  };
}

/**
 * Load the project timesheet for a month from the backend RPC and aggregate it.
 *
 * Read-only and backend-only: the client sends just { userId } + month. The
 * server reads the config from `timesheet_settings`, resolves the viewer's
 * role/scope from the roles config, and returns the full scope-visible slice.
 * This hook never reads the entity store and never mutates — configuration
 * lives behind the admin settings dialog. A change of a record of the bound
 * entities or of the config re-reads the month; the previous month stays on
 * screen while the next one is read.
 *
 * Employee/department/project filters narrow CLIENT-SIDE in `aggregate`, so the
 * filter option lists always reflect the full scope-visible set and changing a
 * filter re-aggregates without a refetch.
 */
export function useProjectTimesheet(
  input: ProjectTimesheetInput,
): UseProjectTimesheet {
  const {
    month,
    employeeId = null,
    departmentId = null,
    projectId = null,
    page,
    pageSize,
  } = input;

  // Automation group labels need entity display names — schema only (the
  // catalog of definitions), no records.
  const { entities } = useEntityConfig();
  const entityNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const entity of entities) {
      names[entity.id] = getEntityDisplayName(entity);
    }
    return names;
  }, [entities]);

  // The config only tells which entities to listen to.
  const uid = useErUid();
  const settings = useQuery({
    queryKey: timesheetKeys.settings(uid),
    queryFn: loadTimesheetSettings,
    enabled: uid != null,
  });
  const scopes = useMemo<ErChangeScope[]>(
    () => [
      { kind: "table", table: TIMESHEET_SETTINGS_TABLE },
      ...timesheetSourceEntityIds(settings.data ?? null).map((entityId) => ({
        kind: "records" as const,
        entityId,
      })),
    ],
    [settings.data],
  );
  useRecordChanges(scopes);

  // Fetch depends only on month + viewer (not on filters/pagination).
  const slices = useQuery({
    queryKey: timesheetKeys.month(uid, month),
    queryFn: () => readTimesheetSlices(month),
    enabled: uid != null,
    placeholderData: keepPreviousData,
  });

  const ready = slices.isError ? null : (slices.data ?? null);

  const data = useMemo(() => {
    if (!ready || !ready.hasSource) return null;
    return aggregateProjectTimesheet(ready.rowSeeds, ready.entries, {
      month,
      employeeId,
      departmentId,
      projectId,
      page,
      pageSize,
      accessScope: ready.accessScope,
      columns: ready.columns,
      entityNames,
    });
  }, [
    ready,
    month,
    employeeId,
    departmentId,
    projectId,
    page,
    pageSize,
    entityNames,
  ]);

  return {
    data,
    isLoading: slices.data === undefined && !slices.isError,
    isError: slices.isError,
    error: slices.isError ? slices.error : null,
    hasSource: ready ? ready.hasSource : true,
  };
}
