/**
 * SQL side of automation condition parity: the shared fixtures
 * (`condition-parity-cases.ts`) through the latest migration definitions of the
 * condition functions on an in-memory PGlite (no Docker or network).
 * TS side — condition-parity.test.ts.
 * Run: npm run test:sql
 */
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import { AUTOMATION_CONDITION_PARITY_CASES } from "./condition-parity-cases";

/**
 * SQL functions behind `automation_conditions_match`, dependencies first, each
 * with the migration that holds its latest definition. Update the file name
 * when a newer migration redefines the function.
 */
const CONDITION_FUNCTIONS = [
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
] as const;

/** Last `create or replace function public.<name>(…)` statement in a migration. */
function functionDefinition(name: string, fileName: string): string {
  const sql = loadMigration(fileName);
  const start = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+public\\.${name}\\s*\\(`,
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

async function main() {
  const db = await newPgLite();
  const failures: string[] = [];
  try {
    for (const [name, fileName] of CONDITION_FUNCTIONS) {
      await db.exec(functionDefinition(name, fileName));
    }

    for (const item of AUTOMATION_CONDITION_PARITY_CASES) {
      const sqlActual = await runJson<boolean>(
        db,
        "SELECT public.automation_conditions_match($1::jsonb, $2::jsonb, $3::jsonb)",
        [
          JSON.stringify(item.conditions),
          JSON.stringify(item.values),
          JSON.stringify(item.previousValues ?? {}),
        ],
      );
      if (sqlActual !== item.expected) {
        failures.push(
          `${item.id}: expected ${item.expected}, sql ${sqlActual}`,
        );
      }
    }
  } finally {
    await db.close();
  }

  if (failures.length > 0) {
    throw new Error(
      `condition parity: ${failures.length} case(s) differ\n${failures.join("\n")}`,
    );
  }
  console.log(
    `condition-parity.sql.test: ok (${AUTOMATION_CONDITION_PARITY_CASES.length} cases)`,
  );
}

await main();
