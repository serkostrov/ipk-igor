/**
 * Record changes manager: single channel per scope, ref-count cleanup,
 * 150ms debounced invalidation, and refetch on (re-)SUBSCRIBED.
 * Run: npx --yes vite-node src/entities/entity/api/record-changes-manager.test.ts
 */
import type { ErChangeEvent, ErChangeScope } from "../model/er-types";
import {
  RECORD_CHANGES_FLUSH_DEBOUNCE_MS,
  createRecordChangesManager,
  type RealtimeChannelLike,
  type RealtimeClientLike,
  type RecordChangesInvalidator,
} from "./record-changes-manager";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertSame(actual: unknown, expected: unknown, message: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(`${message}: ${left} !== ${right}`);
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type MockChannel = RealtimeChannelLike & {
  topic: string;
  onCalls: number;
  subscribeCalls: number;
  emitPayload: (payload: {
    eventType: "INSERT" | "UPDATE" | "DELETE";
    new: Record<string, unknown> | null;
    old: Record<string, unknown> | null;
  }) => void;
  emitStatus: (status: string, err?: Error) => void;
};

function createMockClient() {
  const channels = new Map<string, MockChannel>();
  let channelCalls = 0;
  let removeCalls = 0;

  const client: RealtimeClientLike = {
    channel(topic: string) {
      channelCalls++;
      const existing = channels.get(topic);
      if (existing) return existing;

      let payloadCb: ((payload: never) => void) | null = null;
      let statusCb: ((status: string, err?: Error) => void) | null = null;

      const ch: MockChannel = {
        topic,
        onCalls: 0,
        subscribeCalls: 0,
        on(_type, _filter, cb) {
          ch.onCalls++;
          payloadCb = cb as (payload: never) => void;
          return ch;
        },
        subscribe(cb) {
          ch.subscribeCalls++;
          statusCb = cb ?? null;
          return ch;
        },
        emitPayload(payload) {
          payloadCb?.(payload as never);
        },
        emitStatus(status, err) {
          statusCb?.(status, err);
        },
      };
      channels.set(topic, ch);
      return ch;
    },
    removeChannel(channel: RealtimeChannelLike) {
      removeCalls++;
      for (const [topic, ch] of channels.entries()) {
        if (ch === channel) channels.delete(topic);
      }
      return Promise.resolve("ok");
    },
  };

  return {
    client,
    getChannel: (topic: string) => channels.get(topic) ?? null,
    get channelCalls() {
      return channelCalls;
    },
    get removeCalls() {
      return removeCalls;
    },
  };
}

async function main() {
  assertSame(
    RECORD_CHANGES_FLUSH_DEBOUNCE_MS,
    150,
    "debounce constant matches contract",
  );

  // 1) Two subscribers on the same scope → one channel, one .on, both receive event.
  // 2) Unsubscribing one keeps channel alive; unsubscribing last calls removeChannel once.
  {
    const mock = createMockClient();
    const recordInvalidations: Array<{
      entityId: string | null;
      recordIds: readonly string[];
    }> = [];
    const tableInvalidations: Array<{
      table: string;
      recordIds: readonly string[];
    }> = [];
    const invalidator: RecordChangesInvalidator = {
      entityRecords(entityId, recordIds) {
        recordInvalidations.push({ entityId, recordIds });
      },
      table(table, recordIds) {
        tableInvalidations.push({ table, recordIds });
      },
    };

    const manager = createRecordChangesManager(mock.client, invalidator);
    const scope: ErChangeScope = { kind: "records", entityId: "entity-deals" };
    const seenA: ErChangeEvent[] = [];
    const seenB: ErChangeEvent[] = [];

    const unsubA = manager.subscribeRecordChanges(scope, (ev) =>
      seenA.push(ev),
    );
    const unsubB = manager.subscribeRecordChanges(scope, (ev) =>
      seenB.push(ev),
    );

    const ch = mock.getChannel("er:rec:entity-deals");
    assert(ch !== null, "channel created for records scope");
    assertSame(mock.channelCalls, 1, "only one channel() call for two subs");
    assertSame(ch.onCalls, 1, "only one .on() registration");
    assertSame(ch.subscribeCalls, 1, "only one .subscribe() call");

    ch.emitPayload({
      eventType: "UPDATE",
      new: { id: "rec-1", entity_id: "entity-deals" },
      old: null,
    });
    assertSame(seenA.length, 1, "first subscriber received event");
    assertSame(seenB.length, 1, "second subscriber received event");
    assertSame(seenA[0].recordId, "rec-1", "recordId propagated");
    assertSame(seenA[0].entityId, "entity-deals", "entityId propagated");

    unsubA();
    assertSame(
      mock.removeCalls,
      0,
      "channel stays open while one subscriber remains",
    );

    unsubB();
    assertSame(
      mock.removeCalls,
      1,
      "removeChannel called once when last subscriber leaves",
    );

    // Pending debounce timer must be cancelled on full unsubscribe.
    await delay(200);
    assertSame(
      recordInvalidations.length,
      0,
      "no invalidation after all subscribers unsubscribed",
    );
    assertSame(tableInvalidations.length, 0, "no table invalidation");
  }

  // 3) Burst of events → invalidation fires no earlier than 150ms and once per burst.
  {
    const mock = createMockClient();
    const calls: Array<{
      at: number;
      entityId: string | null;
      recordIds: readonly string[];
    }> = [];
    const invalidator: RecordChangesInvalidator = {
      entityRecords(entityId, recordIds) {
        calls.push({ at: Date.now(), entityId, recordIds });
      },
      table() {},
    };

    const manager = createRecordChangesManager(mock.client, invalidator);
    const scope: ErChangeScope = { kind: "records", entityId: "entity-dds" };
    const unsub = manager.subscribeRecordChanges(scope, () => {});
    const ch = mock.getChannel("er:rec:entity-dds");
    assert(ch !== null, "channel created for burst test");

    const startedAt = Date.now();
    ch.emitPayload({
      eventType: "INSERT",
      new: { id: "r1", entity_id: "entity-dds" },
      old: null,
    });
    ch.emitPayload({
      eventType: "UPDATE",
      new: { id: "r2", entity_id: "entity-dds" },
      old: null,
    });
    ch.emitPayload({
      eventType: "DELETE",
      new: null,
      old: { id: "r1" },
    });

    await delay(70);
    assertSame(calls.length, 0, "invalidation has not fired before 150ms");

    await delay(140);
    assertSame(calls.length, 1, "burst collapsed into single invalidation");
    assert(
      calls[0].at - startedAt >= 135,
      `invalidation waited debounce window (elapsed=${calls[0].at - startedAt}ms)`,
    );
    assertSame(calls[0].entityId, "entity-dds", "entityId matches scope");
    assertSame(calls[0].recordIds, ["r1", "r2"], "recordIds deduplicated");

    unsub();
  }

  // 4) Initial SUBSCRIBED does not refetch; reconnect SUBSCRIBED after a drop
  // invalidates the scope once after the 150ms debounce window.
  {
    const mock = createMockClient();
    const recordInvalidations: Array<string | null> = [];
    const tableInvalidations: string[] = [];
    const invalidator: RecordChangesInvalidator = {
      entityRecords(entityId) {
        recordInvalidations.push(entityId);
      },
      table(table) {
        tableInvalidations.push(table);
      },
    };

    const manager = createRecordChangesManager(mock.client, invalidator);
    const unsubRec = manager.subscribeRecordChanges(
      { kind: "records", entityId: "entity-tasks" },
      () => {},
    );
    const chRec = mock.getChannel("er:rec:entity-tasks");
    assert(chRec !== null, "records channel created");

    chRec.emitStatus("SUBSCRIBED");
    await delay(200);
    assertSame(
      recordInvalidations,
      [],
      "initial SUBSCRIBED does not trigger redundant invalidation",
    );

    chRec.emitStatus("CHANNEL_ERROR", new Error("network drop"));
    chRec.emitStatus("SUBSCRIBED");
    assertSame(
      recordInvalidations,
      [],
      "reconnect invalidation waits for debounce window",
    );
    await delay(200);
    assertSame(
      recordInvalidations,
      ["entity-tasks"],
      "reconnect SUBSCRIBED invalidates records scope once",
    );
    unsubRec();

    const unsubTbl = manager.subscribeRecordChanges(
      { kind: "table", table: "payment_allocations" },
      () => {},
    );
    const chTbl = mock.getChannel("er:tbl:payment_allocations");
    assert(chTbl !== null, "table channel created");
    chTbl.emitStatus("SUBSCRIBED");
    await delay(200);
    assertSame(
      tableInvalidations,
      [],
      "initial table SUBSCRIBED does not trigger redundant invalidation",
    );
    chTbl.emitStatus("TIMED_OUT");
    chTbl.emitStatus("SUBSCRIBED");
    await delay(200);
    assertSame(
      tableInvalidations,
      ["payment_allocations"],
      "reconnect SUBSCRIBED invalidates table scope",
    );
    unsubTbl();
  }

  console.log("record-changes-manager: ok");
}

await main();
