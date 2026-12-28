import { registerErInvalidationRule } from "@/entities/entity";
import type { TimesheetSettings } from "../model/config";
import {
  fetchTimesheetSettings,
  TIMESHEET_SETTINGS_TABLE,
} from "./timesheet-settings-api";

/**
 * react-query keys of the timesheet reads (refactoring plan, stream C,
 * module keys). Only what goes to the server is in a key: the month. The
 * config lies outside `all`: a change of a record does not re-read it.
 */
export const timesheetKeys = {
  all: (uid: string | null) => ["timesheet", uid] as const,
  month: (uid: string | null, month: string) =>
    ["timesheet", uid, month] as const,
  settings: (uid: string | null) => ["timesheet-settings", uid] as const,
};

/**
 * Entities whose records the timesheet is built from: the catalogs it shows
 * by name, and the hosts and session journals of each source. A config saved
 * before the shared catalogs existed lacks them, hence the optional reads.
 */
export function timesheetSourceEntityIds(
  settings: TimesheetSettings | null,
): string[] {
  if (!settings) return [];
  const shared = settings.shared ?? null;
  const ids = [
    shared?.usersEntityId,
    shared?.deptEntityId,
    shared?.projectEntityId,
    shared?.taskEntityId,
    shared?.stageEntityId,
    ...settings.sources.flatMap((source) => [
      source.hostEntityId,
      source.entryEntityId,
    ]),
  ];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
}

registerErInvalidationRule({
  table: TIMESHEET_SETTINGS_TABLE,
  keys: ({ authUserId }) => [
    [...timesheetKeys.all(authUserId)],
    [...timesheetKeys.settings(authUserId)],
  ],
});

/** Entity ids known only once the settings are read. */
let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/**
 * Bind the timesheet reads to the records of the bound entities; the same
 * binding is registered once.
 */
function registerTimesheetInvalidationRules(
  settings: TimesheetSettings | null,
): void {
  const ids = timesheetSourceEntityIds(settings);
  const signature = ids.join("\n");
  if (signature === registered.signature) return;
  for (const unregister of registered.unregister) unregister();
  registered = {
    signature,
    unregister: ids.map((entityId) =>
      registerErInvalidationRule({
        entityId,
        keys: ({ authUserId }) => [[...timesheetKeys.all(authUserId)]],
      }),
    ),
  };
}

/** Read the timesheet config and bind the timesheet reads to its entities. */
export async function loadTimesheetSettings(): Promise<TimesheetSettings | null> {
  const settings = await fetchTimesheetSettings();
  registerTimesheetInvalidationRules(settings);
  return settings;
}
