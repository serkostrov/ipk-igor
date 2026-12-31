import { useMemo } from "react";
import {
  getEntityValueContext,
  getSystemUserName,
  getSystemUsersEntity,
  parseEntityRelationIds,
  SYSTEM_USERS_FIELD_ROLE_ID,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { useRoles } from "@/entities/access";

export type PayrollEmployeeProfile = {
  id: string;
  name: string;
  roleId: string;
  roleName: string;
  legalId: string | null;
  departmentId: string | null;
  staffKind: string;
};

const EMPTY_LABEL = {
  legal: "Без юрлица",
  department: "Без отдела",
  role: "Без роли",
  staff: "Без вида персонала",
} as const;

export function payrollEmptyGroupLabel(kind: keyof typeof EMPTY_LABEL): string {
  return EMPTY_LABEL[kind];
}

function fieldByNames(
  entity: Entity,
  names: readonly string[],
): EntityField | undefined {
  const wanted = new Set(names.map((name) => name.trim().toLowerCase()));
  return entity.fields.find((field) =>
    wanted.has(field.name.trim().toLowerCase()),
  );
}

function listLabel(field: EntityField | undefined, value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  return field?.listOptions?.find((option) => option.id === raw)?.name ?? raw;
}

function firstRelationId(value: string | undefined): string | null {
  return parseEntityRelationIds(value)[0] ?? null;
}

export function buildPayrollEmployeeProfiles(
  entities: readonly Entity[],
  records: readonly EntityRecord[],
  roleNameById: ReadonlyMap<string, string>,
): PayrollEmployeeProfile[] {
  const users = getSystemUsersEntity(entities);
  if (!users) return [];
  const legalField = fieldByNames(users, ["Юрлицо", "Юридическое лицо"]);
  const departmentField = fieldByNames(users, ["Отдел"]);
  const staffField = fieldByNames(users, ["Вид персонала"]);
  const roleField =
    users.fields.find((field) => field.id === SYSTEM_USERS_FIELD_ROLE_ID) ??
    fieldByNames(users, ["Роль"]);

  return records
    .map((record) => {
      const roleId = (record.values[roleField?.id ?? ""] ?? "").trim();
      const staffRaw = staffField
        ? (record.values[staffField.id] ?? "").trim()
        : "";
      return {
        id: record.id,
        name: getSystemUserName([...entities], record.id) ?? record.id,
        roleId,
        roleName:
          roleNameById.get(roleId) ||
          listLabel(roleField, roleId) ||
          EMPTY_LABEL.role,
        legalId: legalField
          ? firstRelationId(record.values[legalField.id])
          : null,
        departmentId: departmentField
          ? firstRelationId(record.values[departmentField.id])
          : null,
        staffKind: listLabel(staffField, staffRaw) || EMPTY_LABEL.staff,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name, "ru"));
}

export function usePayrollEmployeeProfiles(): PayrollEmployeeProfile[] {
  const { entities } = useEntityConfig();
  const roles = useRoles();
  return useMemo(() => {
    const users = getSystemUsersEntity(entities);
    if (!users) return [];
    const roleNameById = new Map(roles.map((role) => [role.id, role.name]));
    return buildPayrollEmployeeProfiles(
      entities,
      getEntityValueContext(entities).getRecords(users.id),
      roleNameById,
    );
  }, [entities, roles]);
}

export function payrollProfileMap(
  profiles: readonly PayrollEmployeeProfile[],
): Map<string, PayrollEmployeeProfile> {
  return new Map(profiles.map((profile) => [profile.id, profile]));
}
