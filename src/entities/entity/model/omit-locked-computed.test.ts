/**
 * Computed lookup values must not be written back with a record patch.
 * Run: npx --yes vite-node src/entities/entity/model/omit-locked-computed.test.ts
 */
import { omitLockedComputedFieldValues } from "./field";
import type { EntityFieldType } from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const entity = {
  fields: [
    { id: "funnel", type: "relation" as EntityFieldType },
    { id: "chief", type: "lookup" as EntityFieldType },
    {
      id: "manual",
      type: "formula" as EntityFieldType,
      allowManualInput: true,
    },
  ],
};

const patch = omitLockedComputedFieldValues(entity, {
  funnel: "funnel-1",
  chief: "Шишов Алексей Сергеевич",
  manual: "12",
});

assert(patch.funnel === "funnel-1", "relation stays in the patch");
assert(patch.chief === undefined, "lookup is omitted from the patch");
assert(patch.manual === "12", "manual computed field stays writable");
