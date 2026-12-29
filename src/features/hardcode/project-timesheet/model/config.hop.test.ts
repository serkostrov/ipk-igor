/**
 * Stale field reference detection: multi-hop field paths must resolve through
 * relation targets instead of being flagged as deleted (BF-10 follow-up).
 * Run: npx --yes vite-node src/features/hardcode/project-timesheet/model/config.hop.test.ts
 */
import {
  findStaleFieldRefs,
  type TimesheetSettings,
  type TimesheetSourceConfig,
} from "./config";

function assert(
  condition: boolean,
  message = "assertion failed",
): asserts condition {
  if (!condition) throw new Error(message);
}

/** Entities: host «Разбор ТКП» → Договор → Проект, plus a journal entity. */
const ENTITIES = [
  {
    id: "entity-tkp",
    fields: [
      { id: "field-name" },
      { id: "field-dogovor", relationEntityId: "entity-dogovor" },
      { id: "field-status" },
    ],
  },
  {
    id: "entity-dogovor",
    fields: [{ id: "field-project", relationEntityId: "entity-project" }],
  },
  { id: "entity-project", fields: [{ id: "field-p-name" }] },
  {
    id: "entity-journal",
    fields: [
      { id: "field-j-link", relationEntityId: "entity-tkp" },
      { id: "field-j-employee" },
      { id: "field-j-start" },
      { id: "field-j-end" },
      { id: "field-j-hours" },
      { id: "field-j-method" },
      { id: "field-j-comment" },
    ],
  },
];

function source(projectPath: string[]): TimesheetSourceConfig {
  return {
    source: "entity-tkp",
    hostEntityId: "entity-tkp",
    entryEntityId: "entity-journal",
    fields: {
      start: { path: ["field-j-start"] },
      end: { path: ["field-j-end"] },
      hours: { path: ["field-j-hours"] },
      employee: { path: ["field-j-employee"] },
      link: { path: ["field-j-link"] },
      method: { path: ["field-j-method"] },
      timerOption: "opt-timer",
      comment: { path: ["field-j-comment"] },
    },
    host: {
      name: { path: ["field-name"] },
      project: { path: projectPath },
      parentTask: null,
      planned: null,
      startDate: null,
      due: null,
      status: { path: ["field-status"] },
      finalStatusOptions: [],
      stage: null,
      assignee: null,
    },
    outputs: [],
  };
}

function settings(projectPath: string[]): TimesheetSettings {
  return {
    shared: {
      usersEntityId: "entity-users",
      userNameField: null,
      userDeptField: null,
      userLegalField: null,
      deptEntityId: null,
      deptNameField: null,
      projectEntityId: "entity-project",
      projectNameField: "field-p-name",
      taskEntityId: "entity-tkp",
      taskNameField: "field-name",
      stageEntityId: null,
      stageNameField: null,
    },
    sources: [source(projectPath)],
    columns: [],
  };
}

function issuesFor(projectPath: string[]) {
  return findStaleFieldRefs(settings(projectPath), ENTITIES);
}

// 1. Двухшаговая цепочка «Договор → Проект» — валидна, ложного «удалено» нет.
assert(
  issuesFor(["field-dogovor", "field-project"]).length === 0,
  "valid multi-hop path must produce no issues",
);

// 2. Битое поле на втором шаге — фиксируется именно оно.
const brokenLeaf = issuesFor(["field-dogovor", "field-gone"]);
assert(
  brokenLeaf.length === 1 && brokenLeaf[0].ref === "field-gone",
  "missing leaf field must be reported",
);

// 3. Битое поле на первом шаге — тоже.
const brokenHop0 = issuesFor(["field-gone", "field-project"]);
assert(
  brokenHop0.length === 1 && brokenHop0[0].ref === "field-gone",
  "missing hop-0 field must be reported",
);

// 4. Одношаговое поле работает как раньше.
assert(issuesFor(["field-status"]).length === 0, "single-hop path stays clean");

// 5. Несуществующая сущность-владелец — домен серверного валидатора.
const settingsMissingOwner = settings(["field-anywhere"]);
settingsMissingOwner.sources[0].hostEntityId = "entity-gone";
assert(
  findStaleFieldRefs(settingsMissingOwner, ENTITIES).length === 0,
  "missing owner entity stays in the server validator's domain",
);

// 6. Пустой слот не даёт замечаний.
assert(issuesFor([]).length === 0, "empty slot produces no issues");

console.log("config.hop.test: all assertions passed");
