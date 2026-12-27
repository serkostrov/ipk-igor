/**
 * Founder must not reshape menu / entities / roles / automations.
 * Run: npx --yes vite-node src/entities/access/model/founder-settings.hop.test.ts
 */
import {
  allowedSettingsTabs,
  canAccessSettings,
  canSettingsTab,
} from "./permissions";
import {
  createEmployeeRole,
  isFounderRole,
  ROLE_FOUNDER_ID,
  type Role,
  type SettingsTabId,
} from "./types";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function roleNamed(name: string, id = `role-test-${name}`): Role {
  const role = createEmployeeRole();
  role.id = id;
  role.name = name;
  role.permissions.settingsTabs = "*";
  return role;
}

const BLOCKED: SettingsTabId[] = ["menu", "entities", "roles", "automations"];
const ALLOWED: SettingsTabId[] = [
  "notifications",
  "timesheet",
  "schedule",
  "finance",
  "payment-calendar",
  "related-leads",
  "calendar",
  "payroll",
];

assert(isFounderRole(roleNamed("Учредитель")), "name «Учредитель»");
assert(
  isFounderRole(roleNamed("учредитель ЦИПК", ROLE_FOUNDER_ID)),
  "canonical id",
);
assert(
  !isFounderRole(roleNamed("Ассистент учредителя")),
  "assistant is not founder",
);
assert(
  !isFounderRole(roleNamed("Ассистен учредителя")),
  "typo assistant is not founder",
);
assert(!isFounderRole(roleNamed("Генеральный директор")), "GD is not founder");

const founder = roleNamed("Учредитель", ROLE_FOUNDER_ID);
for (const tab of BLOCKED) {
  assert(!canSettingsTab(founder, tab), `founder blocked: ${tab}`);
}
for (const tab of ALLOWED) {
  assert(canSettingsTab(founder, tab), `founder allowed: ${tab}`);
}

const allowed = allowedSettingsTabs(founder);
assert(Array.isArray(allowed), "founder tabs are a concrete list");
assert(
  BLOCKED.every((tab) => !allowed.includes(tab)),
  "blocked tabs stripped from allowedSettingsTabs",
);
assert(
  ALLOWED.every((tab) => allowed.includes(tab)),
  "operational tabs remain",
);
assert(
  canAccessSettings(founder),
  "founder still reaches Settings for other tabs",
);

const onlyBlocked: Role = roleNamed("Учредитель");
onlyBlocked.permissions.settingsTabs = [...BLOCKED];
assert(
  !canAccessSettings(onlyBlocked),
  "founder with only structural tabs loses Settings entry",
);

console.log("founder-settings.hop.test.ts: ok");
