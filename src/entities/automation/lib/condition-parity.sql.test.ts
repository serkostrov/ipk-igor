/**
 * SQL side of automation condition parity: the shared fixtures
 * (`condition-parity-cases.ts`) through the latest migration definitions of the
 * condition functions on an in-memory PGlite (no Docker or network).
 * TS side — condition-parity.test.ts.
 * Run: npm run test:sql
 */
import {
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  AUTOMATION_CONDITION_FUNCTIONS,
  loadAutomationFunctions,
} from "../__sql_tests__/automation-sql";
import { AUTOMATION_CONDITION_PARITY_CASES } from "./condition-parity-cases";

async function main() {
  const db = await newPgLite();
  const failures: string[] = [];
  try {
    await loadAutomationFunctions(db, AUTOMATION_CONDITION_FUNCTIONS);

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
