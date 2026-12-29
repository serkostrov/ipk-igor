/**
 * Start / next stage for create-from-«Действие».
 * Run: npx --yes vite-node src/features/crm-actions/lib/stage-plan.test.ts
 */
import type { Entity, EntityField } from "@/entities/entity";
import {
  resolveCrmActionStagePlan,
  resolveEntityStageField,
} from "./stage-plan";

function assertSame(actual: unknown, expected: unknown, message?: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(
      message ? `${message}: ${left} !== ${right}` : `${left} !== ${right}`,
    );
  }
}

function listField(
  id: string,
  name: string,
  options: Array<{ id: string; name: string; hiddenByDefault?: boolean }>,
): EntityField {
  return {
    id,
    name,
    type: "list",
    listMultiple: false,
    listOptions: options.map((option) => ({
      id: option.id,
      name: option.name,
      color: "#000",
      parentOptionId: null,
      hiddenByDefault: option.hiddenByDefault,
    })),
  } as EntityField;
}

function entity(fields: EntityField[], extra: Partial<Entity> = {}): Entity {
  return {
    id: "entity-leads",
    name: "Лид",
    namePlural: "Лиды",
    fields,
    tabs: [],
    views: ["kanban"],
    kanbanFieldId: extra.kanbanFieldId ?? fields[0]?.id ?? null,
    headerFieldId: extra.headerFieldId ?? null,
    ...extra,
  } as Entity;
}

const stage = listField("f-stage", "Стадия", [
  { id: "opt-draft", name: "Черновик" },
  { id: "opt-hidden", name: "Скрытая", hiddenByDefault: true },
  { id: "opt-next", name: "В работе" },
  { id: "opt-done", name: "Готово" },
]);
const named = listField("f-status", "Статус", [
  { id: "opt-new", name: "Новый" },
  { id: "opt-work", name: "В работе" },
]);

assertSame(
  resolveEntityStageField(entity([stage], { kanbanFieldId: stage.id }))?.id,
  stage.id,
  "kanban list is the stage field",
);

const plan = resolveCrmActionStagePlan(
  entity([stage], { kanbanFieldId: stage.id }),
  [],
);
assertSame(plan?.startOptionId, "opt-draft", "draft option is the start stage");
assertSame(plan?.nextOptionId, "opt-next", "next stage skips hidden options");

const noDraft = resolveCrmActionStagePlan(
  entity(
    [
      listField("f-stage", "Стадия", [
        { id: "opt-new", name: "Новый" },
        { id: "opt-work", name: "В работе" },
      ]),
    ],
    { kanbanFieldId: "f-stage" },
  ),
  [],
);
assertSame(noDraft?.startOptionId, "opt-new", "first visible option is start");
assertSame(noDraft?.nextOptionId, "opt-work", "next is the following option");

const headerOnly = entity([named], {
  kanbanFieldId: null,
  headerFieldId: named.id,
  views: ["table"],
});
assertSame(
  resolveEntityStageField(headerOnly)?.id,
  named.id,
  "header list is used when kanban is missing",
);

const lastStage = resolveCrmActionStagePlan(
  entity(
    [listField("f-stage", "Стадия", [{ id: "opt-draft", name: "Черновик" }])],
    { kanbanFieldId: "f-stage" },
  ),
  [],
);
assertSame(
  lastStage?.nextOptionId,
  null,
  "no next stage after the last option",
);

console.log("crm-actions stage-plan: ok");
