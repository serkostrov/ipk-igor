/**
 * Run: npx --yes vite-node src/entities/entity/lib/completed-lead.test.ts
 */
import {
  isDealOrContractEntity,
  isLeadClosed,
  isLeadStageArtifactEntity,
  isLeadsEntity,
} from "./completed-lead";
import type { Entity, EntityRecord } from "../model/types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const leadEntity = {
  id: "entity-leads",
  name: "Лид",
  namePlural: "Лиды",
  kanbanFieldId: "stage",
  fields: [
    {
      id: "stage",
      name: "Стадия",
      type: "list",
      listOptions: [
        { id: "work", name: "Расчет ТКП", final: false },
        { id: "won", name: "Качественный лид", final: true },
        { id: "lost", name: "Некачественный лид", final: true },
      ],
    },
  ],
} as unknown as Entity;

function leadRecord(stage: string): EntityRecord {
  return {
    id: "lead-1",
    values: { stage },
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

assert(isLeadsEntity(leadEntity), "lead entity");
assert(
  isLeadStageArtifactEntity({
    id: "p",
    name: "Протокол запуска",
    namePlural: "Протокол запуска",
  }),
  "protocol is stage data",
);
assert(
  isDealOrContractEntity({ name: "Сделка", namePlural: "Сделки" }),
  "deal host",
);
assert(
  isDealOrContractEntity({ name: "Договор", namePlural: "Договоры" }),
  "contract host",
);
assert(
  !isDealOrContractEntity({
    name: "Доп соглашение",
    namePlural: "Доп соглашения",
  }),
  "amendment is not a contract host",
);
assert(
  !isLeadClosed(leadEntity, leadRecord("work")),
  "open lead stays editable",
);
assert(
  isLeadClosed(leadEntity, leadRecord("won")),
  "success stage closes lead",
);
assert(
  isLeadClosed(leadEntity, leadRecord("lost")),
  "failure stage closes lead",
);

console.log("completed-lead.test.ts ok");
