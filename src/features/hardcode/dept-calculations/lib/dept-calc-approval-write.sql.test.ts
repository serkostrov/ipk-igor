/**
 * GIP approval writes the department calculation status from a TKP task.
 * The GIP role has no entity update on «Расчеты отделов», and the approval
 * task config does not mention that entity, so task-form write must allow
 * only the calculation marked on the pending approval task.
 *
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/dept-calc-approval-write.sql.test.ts
 */
import { newPgLite } from "@/entities/entity/__sql_tests__/sql-test-utils";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const SETUP = `
create or replace function public.deptcalc_norm(p_text text)
returns text language sql immutable as $$
  select replace(lower(btrim(coalesce(p_text, ''))), 'ё', 'е');
$$;

create or replace function public.er_relation_ids(p_value text)
returns text[] language sql immutable as $$
  select case
    when nullif(btrim(coalesce(p_value, '')), '') is null then array[]::text[]
    when left(btrim(p_value), 1) = '[' then coalesce(
      (select array_agg(value) from jsonb_array_elements_text(p_value::jsonb)),
      array[]::text[]
    )
    else array[btrim(p_value)]
  end;
$$;

create or replace function public.er_viewer_identity_ids(p_viewer jsonb)
returns text[] language sql immutable as $$
  select array_remove(array[
    nullif(btrim(coalesce(p_viewer ->> 'authUserId', '')), ''),
    nullif(btrim(coalesce(p_viewer -> 'profile' ->> 'id', '')), '')
  ], null);
$$;

create or replace function public.deptcalc_resolve_bindings()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'entityId', 'ent-calc',
    'tkpEntityId', 'ent-tkp',
    'parentLinkFieldIds', jsonb_build_array('parent')
  );
$$;
`;

const GIP = {
  authUserId: "auth-gip",
  isAdmin: false,
  role: { id: "role-gip", name: "ГИП" },
  profile: { id: "user-gip" },
};

const OTHER = {
  authUserId: "auth-other",
  isAdmin: false,
  role: { id: "role-gip", name: "ГИП" },
  profile: { id: "user-other" },
};

async function allowed(
  db: Awaited<ReturnType<typeof newPgLite>>,
  viewer: unknown,
  recordId: string,
  options: Record<string, unknown>,
) {
  const result = await db.query<{ ok: boolean }>(
    `select public.er_is_task_form_write_allowed($1::jsonb, 'ent-calc', $2, $3::jsonb) as ok`,
    [JSON.stringify(viewer), recordId, JSON.stringify(options)],
  );
  return result.rows[0]?.ok === true;
}

async function main() {
  const db = await newPgLite();
  try {
    await db.exec(SETUP);
    const { readFileSync } = await import("node:fs");
    await db.exec(
      readFileSync(
        "supabase/migrations/20261231140000_deptcalc_gip_approval_status_write.sql",
        "utf8",
      ),
    );
    await db.exec(`
      insert into public.entity_records (id, entity_id, field_values) values
        ('tkp-1', 'ent-tkp', '{}'::jsonb),
        ('calc-a', 'ent-calc', '{"parent":"tkp-1"}'::jsonb),
        ('calc-b', 'ent-calc', '{"parent":"tkp-1"}'::jsonb);
      insert into public.automation_tasks (
        id, process_id, scenario_id, template_id, entity_id, record_id,
        assignee_user_id, status, name, description, config
      ) values (
        'approve-a', 'p1', 's1', 'tmpl-approval', 'ent-tkp', 'tkp-1',
        'user-gip', 'pending', 'Согласовать расчет отдела: ООВиК',
        '[dept-calc:calc-a]', '{}'::jsonb
      );
    `);

    assert(
      await allowed(db, GIP, "calc-a", { taskFormWrite: true }),
      "GIP may write the calculation marked on the pending approval task",
    );
    assert(
      !(await allowed(db, GIP, "calc-b", { taskFormWrite: true })),
      "sibling calculation of the same TKP stays closed",
    );
    assert(
      !(await allowed(db, GIP, "calc-a", {})),
      "write without task-form flag stays closed",
    );
    assert(
      !(await allowed(db, OTHER, "calc-a", { taskFormWrite: true })),
      "another user cannot write the calculation",
    );

    await db.exec(
      `update public.automation_tasks set status = 'completed' where id = 'approve-a'`,
    );
    assert(
      !(await allowed(db, GIP, "calc-a", { taskFormWrite: true })),
      "completed approval no longer grants write",
    );
  } finally {
    await db.close();
  }
  console.log("dept-calc approval write sql tests passed");
}

await main();
