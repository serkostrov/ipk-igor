import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { extractIsoDate, listBusinessDays } from "@/shared/lib/business-days";
import { parseLocalDatetime } from "@/shared/lib/datetime";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { useSessionUser } from "@/entities/session";
import {
  getRunningAutomationTimersVersion,
  subscribeRunningAutomationTimers,
} from "../../automation/model/running-automation-timers-store";
import { useRecordChanges } from "../hooks/use-record-changes";
import { useEntityConfig } from "../hooks/use-entity";
import type { ErChangeScope } from "../model/er-types";
import {
  parseEntityDecimal,
  serializeEntityDecimal,
  serializeEntityRelationIds,
} from "./field";
import { isEntityListOptionFinal } from "./list-process";
import {
  isEntityNameField,
  parseEntityListValueIds,
  parseEntityRelationIds,
  resolveEntityListFieldOptions,
  type Entity,
  type EntityRecord,
  type EntityTimeTracking,
} from "./types";
import { erQueryHash } from "./er-keys";
import { getEntityValueContext } from "./field-value";

function normalizeStatusLabel(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export type EntityTimeTrackingSetup = {
  config: EntityTimeTracking;
  entryEntity: Entity;
};

export type EntityRunningTimer = EntityTimeTrackingSetup & {
  /** Tracked entity and record (record is `null` when it was deleted). */
  entity: Entity;
  record: EntityRecord | null;
  entry: EntityRecord;
  startedAt: Date;
};

export type EntityTimeEntryInput = {
  userRecordId: string;
  start: string;
  end?: string;
  hours?: number;
  method: "timer" | "manual";
  comment?: string;
};

/** Valid time tracking of an entity (entry entity and its fields exist). */
export function getEntityTimeTracking(
  entity: Pick<Entity, "timeTracking">,
  entities: readonly Entity[],
): EntityTimeTrackingSetup | null {
  const config = entity.timeTracking;
  if (!config) return null;
  const entryEntity = entities.find((item) => item.id === config.entryEntityId);
  if (!entryEntity) return null;
  const fieldIds = new Set(entryEntity.fields.map((field) => field.id));
  const required = [
    config.linkFieldId,
    config.employeeFieldId,
    config.startFieldId,
    config.endFieldId,
    config.hoursFieldId,
  ];
  return required.every((id) => fieldIds.has(id))
    ? { config, entryEntity }
    : null;
}

function isRunningEntry(
  entry: EntityRecord,
  config: EntityTimeTracking,
  userRecordId: string,
) {
  return (
    parseEntityRelationIds(entry.values[config.employeeFieldId]).includes(
      userRecordId,
    ) &&
    Boolean(entry.values[config.startFieldId]?.trim()) &&
    !entry.values[config.endFieldId]?.trim()
  );
}

/** The user's started and not stopped entry (one per user). */
export function findRunningTimer(
  entities: readonly Entity[],
  userRecordId: string | null,
): EntityRunningTimer | null {
  if (!userRecordId) return null;
  const ctx = getEntityValueContext(entities);
  for (const entity of entities) {
    const setup = getEntityTimeTracking(entity, entities);
    if (!setup) continue;
    const { config, entryEntity } = setup;
    for (const entry of ctx.getRecords(entryEntity.id)) {
      if (!isRunningEntry(entry, config, userRecordId)) continue;
      const sourceId = parseEntityRelationIds(
        entry.values[config.linkFieldId],
      )[0];
      const startedAt = parseLocalDatetime(entry.values[config.startFieldId]);
      if (!sourceId || !startedAt) continue;
      return {
        ...setup,
        entity,
        record: ctx.getRecord(entity.id, sourceId) ?? null,
        entry,
        startedAt,
      };
    }
  }
  return null;
}

/**
 * Timer is allowed in the record's current status.
 * Empty restriction / empty status / stale option ids → allow (do not soft-lock).
 */
export function canStartEntityTimer(
  config: EntityTimeTracking,
  record: EntityRecord,
  host?: Pick<Entity, "fields"> | null,
  entities: readonly Entity[] = [],
) {
  const statusFieldId = config.statusFieldId?.trim() ?? "";
  if (!statusFieldId || config.statusOptionIds.length === 0) {
    return true;
  }

  const statusField =
    host?.fields.find(
      (field) => field.id === statusFieldId && field.type === "list",
    ) ?? null;
  // Misconfigured mapping must not permanently disable the button.
  if (!statusField) return true;

  const raw = (record.values[statusFieldId] ?? "").trim();
  if (!raw) return true;

  const valueIds = parseEntityListValueIds(raw);
  const allowed = config.statusOptionIds.map((id) => id.trim()).filter(Boolean);
  if (allowed.length === 0) return true;

  const options = resolveEntityListFieldOptions(statusField, entities);
  const knownIds = new Set(options.map((option) => option.id));
  const allowedKnown = allowed.filter((id) => knownIds.has(id));
  // After list options were recreated, saved ids no longer exist — don't block.
  if (allowedKnown.length === 0 && options.length > 0) {
    const current = options.find((option) => valueIds.includes(option.id));
    return current ? !isEntityListOptionFinal(current) : true;
  }

  if (valueIds.some((id) => allowed.includes(id))) return true;

  const selected = options.filter(
    (option) =>
      valueIds.includes(option.id) ||
      normalizeStatusLabel(option.name) === normalizeStatusLabel(raw),
  );
  for (const option of selected) {
    if (allowed.includes(option.id)) return true;
    if (
      allowed.some(
        (id) => normalizeStatusLabel(id) === normalizeStatusLabel(option.name),
      )
    ) {
      return true;
    }
  }

  return false;
}

/** Hours between two stored datetimes, rounded to hundredths. */
export function getTimeEntryHours(start: Date, end: Date) {
  return (
    Math.round(((end.getTime() - start.getTime()) / 3_600_000) * 100) / 100
  );
}

export type EntityTimeEntryRow = {
  entry: EntityRecord;
  startedAt: Date | null;
  endedAt: Date | null;
  hours: number | null;
  employeeId: string | null;
  comment: string | null;
  running: boolean;
};

/**
 * Sum of stored hours on a record’s time journal.
 * `null` — учёта времени нет; `0` — сессий с часами пока нет.
 * Running timers without written hours are skipped (stable field value).
 */
export function sumRecordTimeHours(
  entity: Pick<Entity, "timeTracking">,
  recordId: string,
  entities: readonly Entity[],
): number | null {
  const rows = listRecordTimeEntries(entity, recordId, entities);
  if (!rows) return null;
  let sum = 0;
  for (const row of rows) {
    if (row.hours == null || !Number.isFinite(row.hours)) continue;
    sum += row.hours;
  }
  return Math.round(sum * 100) / 100;
}

/** Time entries linked to one record, newest first. `null` — tracking not set up. */
export function listRecordTimeEntries(
  entity: Pick<Entity, "timeTracking">,
  recordId: string,
  entities: readonly Entity[],
): EntityTimeEntryRow[] | null {
  const setup = getEntityTimeTracking(entity, entities);
  if (!setup) return null;
  const { config, entryEntity } = setup;
  const rows: EntityTimeEntryRow[] = [];
  for (const entry of getEntityValueContext(entities).getRecords(
    entryEntity.id,
  )) {
    if (
      !parseEntityRelationIds(entry.values[config.linkFieldId]).includes(
        recordId,
      )
    ) {
      continue;
    }
    const startedAt = parseLocalDatetime(entry.values[config.startFieldId]);
    const endedAt = parseLocalDatetime(entry.values[config.endFieldId]);
    const hoursRaw = parseEntityDecimal(
      entry.values[config.hoursFieldId] ?? "",
    );
    const employeeId =
      parseEntityRelationIds(entry.values[config.employeeFieldId])[0] ?? null;
    const comment = config.commentFieldId
      ? entry.values[config.commentFieldId]?.trim() || null
      : null;
    const running = Boolean(startedAt) && !endedAt;
    rows.push({
      entry,
      startedAt,
      endedAt,
      hours: Number.isFinite(hoursRaw) ? hoursRaw : null,
      employeeId,
      comment,
      running,
    });
  }
  rows.sort((a, b) => {
    const aMs = a.startedAt?.getTime() ?? 0;
    const bMs = b.startedAt?.getTime() ?? 0;
    return bMs - aMs;
  });
  return rows;
}

/** Values of a new entry: name and context fields come from the record. */
export function buildTimeEntryValues(
  entity: Entity,
  record: EntityRecord,
  { config, entryEntity }: EntityTimeTrackingSetup,
  input: EntityTimeEntryInput,
): Record<string, string> {
  const values: Record<string, string> = {};
  const entryName = entryEntity.fields.find((field) =>
    isEntityNameField(field),
  );
  const recordName = entity.fields.find((field) => isEntityNameField(field));
  if (entryName && recordName) {
    values[entryName.id] = (record.values[recordName.id] ?? "").trim();
  }
  for (const { sourceFieldId, targetFieldId } of config.context) {
    values[targetFieldId] = record.values[sourceFieldId] ?? "";
  }
  values[config.linkFieldId] = serializeEntityRelationIds([record.id]);
  values[config.employeeFieldId] = serializeEntityRelationIds([
    input.userRecordId,
  ]);
  values[config.startFieldId] = input.start;
  if (input.end) values[config.endFieldId] = input.end;
  if (input.hours != null) {
    values[config.hoursFieldId] = serializeEntityDecimal(input.hours);
  }
  const methodOptionId =
    input.method === "timer" ? config.timerOptionId : config.manualOptionId;
  if (config.methodFieldId && methodOptionId) {
    values[config.methodFieldId] = methodOptionId;
  }
  if (config.commentFieldId && input.comment?.trim()) {
    values[config.commentFieldId] = input.comment.trim();
  }
  return values;
}

/** Hours already logged by the user per local day (all tracked entities). */
export function getLoggedHoursByDay(
  entryEntity: Entity,
  config: EntityTimeTracking,
  userRecordId: string,
  entities: readonly Entity[],
): Map<string, number> {
  const result = new Map<string, number>();
  for (const entry of getEntityValueContext(entities).getRecords(
    entryEntity.id,
  )) {
    if (
      !parseEntityRelationIds(entry.values[config.employeeFieldId]).includes(
        userRecordId,
      )
    ) {
      continue;
    }
    const day = extractIsoDate(entry.values[config.startFieldId]);
    const hours = parseEntityDecimal(entry.values[config.hoursFieldId] ?? "");
    if (!day || !Number.isFinite(hours)) continue;
    result.set(day, (result.get(day) ?? 0) + hours);
  }
  return result;
}

export type ManualTimePlan = {
  days: string[];
  /** Days where logged + new hours exceed the daily limit. */
  overLimitDays: string[];
  totalHours: number;
};

/** Business days of the range and the days that break the daily limit. */
export function planManualTimeEntries({
  dateFrom,
  dateTo,
  hoursPerDay,
  dailyLimitHours,
  loggedByDay,
}: {
  dateFrom: string;
  dateTo: string;
  hoursPerDay: number;
  dailyLimitHours: number;
  loggedByDay: Map<string, number>;
}): ManualTimePlan {
  const days =
    hoursPerDay > 0 ? listBusinessDays(dateFrom, dateTo || dateFrom) : [];
  const overLimitDays =
    dailyLimitHours > 0
      ? days.filter(
          (day) =>
            (loggedByDay.get(day) ?? 0) + hoursPerDay > dailyLimitHours + 1e-9,
        )
      : [];
  return {
    days,
    overLimitDays,
    totalHours: Math.round(days.length * hoursPerDay * 100) / 100,
  };
}

// ============================================================================
// Таймеры из базы (B-02). Чтения стора выше остаются до A-22, новые экраны
// читают RPC timer_* из миграции 20261222120002_timer_reads.
// ============================================================================

/** One row of `timer_my_running()`: a journal or a task timer in flight. */
export type RunningTimerRow =
  | {
      kind: "journal";
      /** The tracked entity («Задача», «Подзадача задачника», …). */
      entityId: string;
      recordId: string;
      /** The journal entry holding the timer. */
      journalEntryId: string;
      /** Local wall time of the entry (`ГГГГ-ММ-ДДТЧЧ:ММ:СС`). */
      startedAt: string;
      /** Label of the tracked record, resolved on the server. */
      recordLabel: string | null;
    }
  | {
      kind: "task";
      taskId: string;
      sessionId: string;
      taskName: string;
      /** UTC instant (`ГГГГ-ММ-ДДТЧЧ:ММ:СС.мсZ`). */
      startedAt: string;
    };

export type TimerSessionRow = {
  kind: "journal" | "task";
  /** Journal record id or task time session id. */
  id: string;
  taskId: string | null;
  sessionId: string | null;
  taskName: string | null;
  employeeId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  hours: number | null;
  seconds: number | null;
  comment: string | null;
  running: boolean;
};

export type TimerSessionsPageData = {
  rows: TimerSessionRow[];
  total: number;
  hasMore: boolean;
};

/**
 * Datetime of a timer row: journal entries store the user's local wall time,
 * task sessions store a UTC instant.
 */
export function parseDatetimeByKind(
  value: string,
  kind: "journal" | "task",
): Date | null {
  if (kind === "task") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return parseLocalDatetime(value);
}

/** `timer_my_running` RPC: running journal and task timers of the viewer. */ async function fetchTimerRunning(): Promise<
  RunningTimerRow[]
> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc("timer_my_running");
  if (error) throw new Error(error.message);
  return (data?.running ?? []) as RunningTimerRow[];
}

/** `timer_sessions_page` RPC: sessions of one record, newest first. */
async function fetchTimerSessionsPage(
  entityId: string,
  recordId: string,
  offset: number,
  limit: number,
): Promise<TimerSessionsPageData> {
  if (!isSupabaseConfigured || !supabase) {
    return { rows: [], total: 0, hasMore: false };
  }
  const { data, error } = await supabase.rpc("timer_sessions_page", {
    p_entity_id: entityId,
    p_record_id: recordId,
    p_offset: offset,
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return {
    rows: (data?.rows ?? []) as TimerSessionRow[],
    total: data?.total ?? 0,
    hasMore: data?.hasMore === true,
  };
}

/** `timer_logged_hours_by_day` RPC: the viewer's hours per local day. */
async function fetchTimerLoggedHoursByDay(
  entryEntityId: string,
  from: string,
  to: string,
): Promise<Record<string, number>> {
  if (!isSupabaseConfigured || !supabase) return {};
  const { data, error } = await supabase.rpc("timer_logged_hours_by_day", {
    p_entry_entity_id: entryEntityId,
    p_from: from,
    p_to: to,
  });
  if (error) throw new Error(error.message);
  return (data ?? {}) as Record<string, number>;
}

export const timerKeys = {
  all: (uid: string | null) => ["timer", uid] as const,
  running: (uid: string | null) => ["timer", uid, "running"] as const,
  sessions: (
    uid: string | null,
    recordId: string,
    query: Record<string, unknown>,
  ) => ["timer", uid, "sessions", recordId, erQueryHash(query)] as const,
  logged: (
    uid: string | null,
    entryEntityId: string,
    from: string,
    to: string,
  ) => ["timer", uid, "logged", entryEntityId, from, to] as const,
};

/**
 * Идущие таймеры зрителя — обе разновидности одним запросом. Журнальные
 * записи всех конфигураций timeTracking и открытые сессии заданий приходят
 * с сервера; стор записей не читается.
 */
export function useRunningTimers(): {
  rows: RunningTimerRow[];
  isPending: boolean;
  isError: boolean;
} {
  const queryClient = useQueryClient();
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;
  const { entities } = useEntityConfig();

  // Журналы всех конфигураций timeTracking: их изменения перечитывают таймеры.
  const journalEntityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entity of entities) {
      const setup = getEntityTimeTracking(entity, entities);
      if (setup) ids.add(setup.entryEntity.id);
    }
    return [...ids];
  }, [entities]);

  const scopes = useMemo(() => {
    const list: ErChangeScope[] = journalEntityIds.map((entityId) => ({
      kind: "records",
      entityId,
    }));
    if (uid) {
      list.push({
        kind: "table",
        table: "automation_task_time_sessions",
        filter: `user_id=eq.${uid}`,
      });
    }
    return list;
  }, [journalEntityIds, uid]);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: timerKeys.all(uid) });
  }, [queryClient, uid]);

  // Realtime: вставки/правки журналов и сессий заданий (в холодном режиме —
  // единственная реактивность; таблица сессий попадает в публикацию в A-12a).
  useRecordChanges(scopes, invalidate);

  // Мост на локальные мутации таймера задания (старт/стоп в файлах потока C
  // сигналят этим стором; файлы C не правятся).
  const version = useSyncExternalStore(
    subscribeRunningAutomationTimers,
    getRunningAutomationTimersVersion,
    getRunningAutomationTimersVersion,
  );
  useEffect(invalidate, [version, invalidate]);

  const query = useQuery({
    queryKey: timerKeys.running(uid),
    queryFn: fetchTimerRunning,
    enabled: isSupabaseConfigured,
  });

  return {
    rows: query.data ?? [],
    isPending: query.isPending,
    isError: query.isError,
  };
}

/** Сессии одной записи («Учёт времени»), newest first, постранично. */
export function useTimerSessionsPage(
  entity: Pick<Entity, "id" | "timeTracking">,
  recordId: string,
  limit = 200,
): {
  rows: TimerSessionRow[];
  total: number;
  hasMore: boolean;
  isPending: boolean;
  isError: boolean;
  /** Повторить запрос (кнопка «Повторить» на экране ошибки, BF-04). */
  refetch: () => void;
} {
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;
  const { entities } = useEntityConfig();
  const setup = getEntityTimeTracking(entity, entities);
  const entryEntityId = setup?.entryEntity.id ?? "";

  const query = useQuery({
    queryKey: timerKeys.sessions(uid, recordId, {
      entryEntityId,
      offset: 0,
      limit,
    }),
    queryFn: () => fetchTimerSessionsPage(entity.id, recordId, 0, limit),
    enabled: isSupabaseConfigured && entryEntityId !== "",
  });

  return {
    rows: query.data?.rows ?? [],
    total: query.data?.total ?? 0,
    hasMore: query.data?.hasMore ?? false,
    isPending: query.isPending,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

/** Часы зрителя по дням одного журнала — лимит суток ручного ввода. */
export function useTimerLoggedHoursByDay(
  entryEntityId: string,
  from: string,
  to: string,
): { loggedByDay: Map<string, number>; isPending: boolean } {
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;
  const query = useQuery({
    queryKey: timerKeys.logged(uid, entryEntityId, from, to),
    queryFn: () => fetchTimerLoggedHoursByDay(entryEntityId, from, to),
    enabled: isSupabaseConfigured && entryEntityId !== "" && Boolean(uid),
  });
  const loggedByDay = useMemo(
    () => new Map(Object.entries(query.data ?? {})),
    [query.data],
  );
  return { loggedByDay, isPending: query.isPending };
}
