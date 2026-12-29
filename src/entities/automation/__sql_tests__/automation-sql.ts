/**
 * Loads single automation SQL functions from their migrations into PGlite.
 * Whole automation migrations need the full schema; parity tests only need the
 * evaluator functions, each taken from the migration with its latest version.
 */
import type { PGlite } from "@electric-sql/pglite";
import { loadMigration } from "@/entities/entity/__sql_tests__/sql-test-utils";

/** `[function name, migration file with its latest definition]`. */
export type AutomationSqlFunction = readonly [name: string, fileName: string];

/** Condition evaluator `automation_conditions_match`, dependencies first. */
export const AUTOMATION_CONDITION_FUNCTIONS: readonly AutomationSqlFunction[] =
  [
    ["automation_field_ids", "20260930000000_baseline.sql"],
    ["automation_relation_groups_leaf_ids", "20260930000000_baseline.sql"],
    [
      "automation_count_files_in_named_folder",
      "20261217200003_automation_condition_folder_ops.sql",
    ],
    [
      "automation_condition_rule_match",
      "20261217200003_automation_condition_folder_ops.sql",
    ],
    [
      "automation_conditions_match",
      "20261207133000_fix_empty_condition_group_match.sql",
    ],
  ];

/**
 * Last `create or replace function <schema>.<name>(…)` statement in a
 * migration; `name` without a schema means `public`.
 */
export function functionDefinition(name: string, fileName: string): string {
  const sql = loadMigration(fileName);
  const qualified = (name.includes(".") ? name : `public.${name}`).replace(
    ".",
    "\\.",
  );
  const start = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+${qualified}\\s*\\(`,
    "gi",
  );
  let latest: string | null = null;
  for (const match of sql.matchAll(start)) {
    const from = match.index ?? 0;
    const tag = /as\s+(\$[a-z_]*\$)/i.exec(sql.slice(from));
    if (!tag) throw new Error(`${name}: no dollar-quoted body in ${fileName}`);
    const bodyStart = from + tag.index + tag[0].length;
    const bodyEnd = sql.indexOf(tag[1], bodyStart);
    const end = sql.indexOf(";", bodyEnd);
    latest = sql.slice(from, end + 1);
  }
  if (!latest) throw new Error(`${name}: not found in ${fileName}`);
  return latest;
}

export async function loadAutomationFunctions(
  db: PGlite,
  functions: readonly AutomationSqlFunction[],
): Promise<void> {
  for (const [name, fileName] of functions) {
    await db.exec(functionDefinition(name, fileName));
  }
}
