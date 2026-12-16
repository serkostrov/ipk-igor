/**
 * Deal card «Расчёт» visibility by role name.
 * Run: npx --yes vite-node src/features/hardcode/deal-card/model/visibility.hop.test.ts
 */
import { createEmployeeRole, type Role } from "@/entities/access";
import { resolveDealCardVisibility } from "./visibility";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function roleNamed(name: string): Role {
  return { ...createEmployeeRole(), id: `role-test-${name}`, name };
}

assert(
  resolveDealCardVisibility(roleNamed("Учредитель")).showFinance,
  "founder sees finance",
);
assert(
  resolveDealCardVisibility(roleNamed("Генеральный директор")).showFinance,
  "GD sees finance",
);
assert(
  resolveDealCardVisibility(roleNamed("Финансовый менеджер")).showFinance,
  "finance manager sees finance",
);
assert(
  !resolveDealCardVisibility(roleNamed("Ассистен учредителя")).showFinance,
  "founder assistant does not get finance by name alone",
);
assert(
  !resolveDealCardVisibility(roleNamed("ГИП")).showFinance,
  "GIP does not see finance",
);

console.log("visibility.hop.test.ts: ok");
