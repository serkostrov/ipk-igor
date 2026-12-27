/**
 * Shared fixtures for TS ↔ SQL `automation_conditions_match` parity.
 * Data only — no app imports, so the SQL test (node tsconfig, no DOM) can load it.
 * TS side: condition-parity.test.ts; SQL side: condition-parity.sql.test.ts.
 */

import type { AutomationConditions } from "../model/conditions";

export type ConditionParityCase = {
  id: string;
  conditions: AutomationConditions;
  values: Record<string, string>;
  previousValues?: Record<string, string>;
  expected: boolean;
};

const FILES_FIELD_ID = "__tab_files__:tab-docs";
const CREATED_AT = "2026-01-01T00:00:00.000Z";

type FilesTreeEntry = {
  id: string;
  name: string;
  kind: "folder" | "file";
  parentId: string | null;
  createdAt: string;
};

const FOLDER_DOCS: FilesTreeEntry = {
  id: "f1",
  name: "Договоры",
  kind: "folder",
  parentId: null,
  createdAt: CREATED_AT,
};

const FOLDER_ACTS: FilesTreeEntry = {
  id: "f2",
  name: "Акты",
  kind: "folder",
  parentId: null,
  createdAt: CREATED_AT,
};

function fileIn(id: string, parentId: string): FilesTreeEntry {
  return {
    id,
    name: `${id}.pdf`,
    kind: "file",
    parentId,
    createdAt: CREATED_AT,
  };
}

/** One folder rule on a files-tab value; `expected` defaults to false (negative case). */
function folderCase(
  id: string,
  operator: "folderHasFiles" | "folderEmpty",
  folderName: string,
  entries: FilesTreeEntry[],
  expected = false,
): ConditionParityCase {
  return {
    id,
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: FILES_FIELD_ID,
          operator,
          value: folderName,
        },
      ],
    },
    values: { [FILES_FIELD_ID]: JSON.stringify(entries) },
    expected,
  };
}

export const AUTOMATION_CONDITION_PARITY_CASES: ConditionParityCase[] = [
  {
    id: "empty-rules-match",
    conditions: { version: 1, match: "all", rules: [] },
    values: {},
    expected: true,
  },
  {
    id: "all-equals",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "status",
          operator: "equals",
          value: "open",
        },
      ],
    },
    values: { status: "open" },
    expected: true,
  },
  {
    id: "all-equals-fail",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "status",
          operator: "equals",
          value: "open",
        },
      ],
    },
    values: { status: "closed" },
    expected: false,
  },
  {
    id: "any-group",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "group",
          id: "g1",
          match: "any",
          rules: [
            {
              kind: "rule",
              id: "r1",
              fieldId: "a",
              operator: "equals",
              value: "1",
            },
            {
              kind: "rule",
              id: "r2",
              fieldId: "b",
              operator: "equals",
              value: "2",
            },
          ],
        },
      ],
    },
    values: { a: "0", b: "2" },
    expected: true,
  },
  {
    id: "any-with-empty-group-ignores-placeholder",
    conditions: {
      version: 1,
      match: "any",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "role",
          operator: "in",
          values: ["role-gd"],
        },
        {
          kind: "group",
          id: "g-empty",
          match: "all",
          rules: [],
        },
      ],
    },
    values: { role: "role-project-manager" },
    expected: false,
  },
  {
    id: "any-with-empty-group-still-matches-real-rule",
    conditions: {
      version: 1,
      match: "any",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "role",
          operator: "in",
          values: ["role-gd"],
        },
        {
          kind: "group",
          id: "g-empty",
          match: "all",
          rules: [],
        },
      ],
    },
    values: { role: "role-gd" },
    expected: true,
  },
  {
    id: "field-transition",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "stage",
          operator: "fieldTransition",
          value: JSON.stringify({ from: "a", to: "b" }),
        },
      ],
    },
    values: { stage: "b" },
    previousValues: { stage: "a" },
    expected: true,
  },
  {
    id: "field-changed",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "stage",
          operator: "fieldChanged",
        },
      ],
    },
    values: { stage: "b" },
    previousValues: { stage: "a" },
    expected: true,
  },
  {
    id: "empty-operator",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "note",
          operator: "empty",
        },
      ],
    },
    values: { note: "" },
    expected: true,
  },
  {
    id: "folder-has-files",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "__tab_files__:tab-docs",
          operator: "folderHasFiles",
          value: "Договоры",
        },
      ],
    },
    values: {
      "__tab_files__:tab-docs": JSON.stringify([
        {
          id: "f1",
          name: "Договоры",
          kind: "folder",
          parentId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "file1",
          name: "a.pdf",
          kind: "file",
          parentId: "f1",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    },
    expected: true,
  },
  {
    id: "folder-empty",
    conditions: {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: "r1",
          fieldId: "__tab_files__:tab-docs",
          operator: "folderEmpty",
          value: "Договоры",
        },
      ],
    },
    values: {
      "__tab_files__:tab-docs": JSON.stringify([
        {
          id: "f1",
          name: "Договоры",
          kind: "folder",
          parentId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    },
    expected: true,
  },
  folderCase("folder-has-files-empty-folder", "folderHasFiles", "Договоры", [
    FOLDER_DOCS,
  ]),
  folderCase("folder-has-files-other-folder", "folderHasFiles", "Договоры", [
    FOLDER_DOCS,
    FOLDER_ACTS,
    fileIn("file1", FOLDER_ACTS.id),
  ]),
  folderCase(
    "folder-has-files-case-insensitive",
    "folderHasFiles",
    "  договоры ",
    [FOLDER_DOCS, fileIn("file1", FOLDER_DOCS.id)],
    true,
  ),
  folderCase("folder-has-files-missing-folder", "folderHasFiles", "Договоры", [
    FOLDER_ACTS,
  ]),
  folderCase("folder-empty-with-files", "folderEmpty", "Договоры", [
    FOLDER_DOCS,
    fileIn("file1", FOLDER_DOCS.id),
  ]),
  folderCase(
    "folder-empty-missing-folder",
    "folderEmpty",
    "Договоры",
    [FOLDER_ACTS],
    true,
  ),
];
