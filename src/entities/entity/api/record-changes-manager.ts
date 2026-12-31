import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  invalidateErEntityRecords,
  invalidateErTable,
} from "../model/er-invalidation";
import type { ErChangeEvent, ErChangeScope } from "../model/er-types";

type Listener = (event: ErChangeEvent) => void;

type ChangePayload = {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: Record<string, unknown> | null;
  old: Record<string, unknown> | null;
};

export type RealtimeChannelLike = {
  on(
    type: "postgres_changes",
    filter: {
      event: "*";
      schema: "public";
      table: string;
      filter?: string;
    },
    callback: (payload: ChangePayload) => void,
  ): RealtimeChannelLike;
  subscribe(
    callback?: (status: string, err?: Error) => void,
  ): RealtimeChannelLike;
};

export type RealtimeClientLike = {
  channel(topic: string): RealtimeChannelLike;
  removeChannel(channel: RealtimeChannelLike): unknown;
};

export type RecordChangesInvalidator = {
  entityRecords(entityId: string | null, recordIds: readonly string[]): void;
  table(table: string, recordIds: readonly string[]): void;
};

type Entry = {
  channel: RealtimeChannelLike | null;
  listeners: Set<Listener>;
  subscribed: boolean;
  subscribing: boolean;
  hasSubscribedOnce: boolean;
};

type PendingFlush = {
  scope: ErChangeScope;
  entityIds: Set<string | null>;
  recordIds: Set<string>;
};

/** Own echo and a burst of trigger side effects land as one refetch. */
export const RECORD_CHANGES_FLUSH_DEBOUNCE_MS = 150;

export function erScopeKey(scope: ErChangeScope): string {
  if (scope.kind === "records") return `records:${scope.entityId}`;
  return `table:${scope.table}:${scope.filter ?? ""}`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createRecordChangesManager(
  client: RealtimeClientLike | null,
  invalidate: RecordChangesInvalidator,
  debounceMs = RECORD_CHANGES_FLUSH_DEBOUNCE_MS,
) {
  const entries = new Map<string, Entry>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Map<string, PendingFlush>();

  function createChannel(
    scope: ErChangeScope,
    handler: (event: ErChangeEvent) => void,
  ): RealtimeChannelLike | null {
    if (!client) return null;

    const onPayload = (payload: ChangePayload) => {
      // With RLS on, DELETE carries only the primary key in `old`.
      const row = (payload.new ?? payload.old ?? {}) as Record<string, unknown>;
      const recordId = text(row.id);
      const entityId =
        text(row.entity_id) ??
        (scope.kind === "records" && scope.entityId !== "*"
          ? scope.entityId
          : null);
      handler({ scope, event: payload.eventType, recordId, entityId });
    };

    if (scope.kind === "records") {
      // `entity_id = any` in the filter text is not supported; the global scope has no filter.
      const filter =
        scope.entityId === "*"
          ? {}
          : { filter: `entity_id=eq.${scope.entityId}` };
      return client
        .channel(`er:rec:${scope.entityId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "entity_records", ...filter },
          onPayload,
        );
    }

    return client
      .channel(`er:tbl:${scope.table}${scope.filter ? `:${scope.filter}` : ""}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: scope.table,
          ...(scope.filter ? { filter: scope.filter } : {}),
        },
        onPayload,
      );
  }

  function scheduleInvalidation(event: ErChangeEvent): void {
    const key = erScopeKey(event.scope);
    const item = pending.get(key) ?? {
      scope: event.scope,
      entityIds: new Set<string | null>(),
      recordIds: new Set<string>(),
    };
    if (event.recordId) item.recordIds.add(event.recordId);
    if (event.scope.kind === "records") {
      const targetEntityId =
        event.entityId ??
        (event.scope.entityId === "*" ? null : event.scope.entityId);
      item.entityIds.add(targetEntityId);
    }
    pending.set(key, item);

    if (timers.has(key)) return;
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        const current = pending.get(key);
        pending.delete(key);
        if (!current) return;
        const recordIds = [...current.recordIds];
        if (current.scope.kind === "records") {
          if (current.entityIds.has(null) || current.entityIds.size === 0) {
            invalidate.entityRecords(null, recordIds);
          } else {
            for (const eid of current.entityIds) {
              invalidate.entityRecords(eid, recordIds);
            }
          }
        } else {
          invalidate.table(current.scope.table, recordIds);
        }
      }, debounceMs),
    );
  }

  function scheduleReconnectInvalidation(scope: ErChangeScope): void {
    scheduleInvalidation({
      scope,
      event: "UPDATE",
      recordId: null,
      entityId:
        scope.kind === "records"
          ? scope.entityId === "*"
            ? null
            : scope.entityId
          : null,
    });
  }

  function subscribeEntry(
    key: string,
    scope: ErChangeScope,
    entry: Entry,
  ): void {
    if (!entry.channel || entry.subscribed || entry.subscribing) return;
    entry.subscribing = true;
    entry.channel.subscribe((status, error) => {
      if (entries.get(key) !== entry) return;
      if (status === "SUBSCRIBED") {
        const isReconnect = entry.hasSubscribedOnce;
        entry.hasSubscribedOnce = true;
        entry.subscribed = true;
        entry.subscribing = false;
        // Skip invalidation on initial mount connect (active queries are already
        // fetching fresh data). On reconnect after a drop, debounce-invalidate
        // so missed events are refetched without a multi-channel request storm.
        if (isReconnect) {
          scheduleReconnectInvalidation(scope);
        }
        return;
      }
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        entry.subscribing = false;
        entry.subscribed = false;
        // realtime-js rejoins on its own timer; the callback fires again on SUBSCRIBED.
        console.warn("[er] realtime", status, error?.message ?? error);
        return;
      }
      // CLOSED
      entry.subscribing = false;
      entry.subscribed = false;
    });
  }

  function subscribeRecordChanges(
    scope: ErChangeScope,
    listener: Listener,
  ): () => void {
    const key = erScopeKey(scope);
    let entry = entries.get(key);
    if (!entry) {
      const created: Entry = {
        channel: null,
        listeners: new Set<Listener>(),
        subscribed: false,
        subscribing: false,
        hasSubscribedOnce: false,
      };
      entries.set(key, created);
      created.channel = createChannel(scope, (event) => {
        const live = entries.get(key);
        if (!live) return;
        for (const item of live.listeners) item(event);
        scheduleInvalidation(event);
      });
      entry = created;
      subscribeEntry(key, scope, created);
    }
    entry.listeners.add(listener);

    return () => {
      const current = entries.get(key);
      if (!current) return;
      current.listeners.delete(listener);
      if (current.listeners.size > 0) return;
      entries.delete(key);
      const timer = timers.get(key);
      if (timer) {
        clearTimeout(timer);
        timers.delete(key);
      }
      pending.delete(key);
      const channel = current.channel;
      current.channel = null;
      current.subscribed = false;
      current.subscribing = false;
      if (channel && client) void client.removeChannel(channel);
    };
  }

  return { subscribeRecordChanges };
}

const defaultManager = createRecordChangesManager(
  isSupabaseConfigured
    ? (supabase as unknown as RealtimeClientLike | null)
    : null,
  {
    entityRecords: invalidateErEntityRecords,
    table: invalidateErTable,
  },
);

/**
 * Subscribe to changes of one scope. Results arrive as cache invalidations
 * (+ `listener` for callers that need the raw event).
 * Calling again while subscribed adds a listener to the same channel.
 */
export const subscribeRecordChanges = defaultManager.subscribeRecordChanges;
