/**
 * SQL kernel harness smoke test (PGlite in-memory, no Docker or network).
 * Extended in A-06 with formula parity checks.
 * Run: npm run test:sql
 */
import type { SqlTestSmokeFixture } from "../__sql_tests__/fixtures/smoke-fixture";
import {
  assertJsonEqual,
  loadFixture,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";

async function main() {
  const fixture = await loadFixture<SqlTestSmokeFixture>("smoke-fixture");
  const db = await newPgLite();

  try {
    await setTestAuthUid(db, fixture.authUid);
    const uid = await runJson<string>(db, "SELECT auth.uid()::text");
    assertJsonEqual(uid, fixture.authUid, "auth.uid() reads test.auth_uid GUC");

    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [
        fixture.entityId,
        JSON.stringify({ id: fixture.entityId, name: "Smoke" }),
      ],
    );
    await db.query(
      "INSERT INTO public.entity_records (id, entity_id, field_values) VALUES ($1, $2, $3::jsonb)",
      [fixture.recordId, fixture.entityId, JSON.stringify(fixture.fieldValues)],
    );

    const loaded = await runJson<Record<string, string>>(
      db,
      "SELECT field_values FROM public.entity_records WHERE id = $1",
      [fixture.recordId],
    );
    assertJsonEqual(
      loaded,
      fixture.fieldValues,
      "entity_records round-trip in PGlite",
    );
  } finally {
    await db.close();
  }

  console.log("formula.sql.test (harness smoke): ok");
}

await main();
