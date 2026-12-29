import { applyRecordListChange } from "@/features/automation-tasks";
import { canEntity, ROLE_EMPLOYEE_ID, type Role } from "@/entities/access";
import {
  createErRecord,
  expandUserSpawnRecordValues,
  inviteSystemUser,
  invalidateErEntityRecords,
  isEntityNameField,
  SYSTEM_ENTITY_KEY_USERS,
  SYSTEM_USERS_FIELD_ROLE_ID,
  toEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import type { CrmActionCreateResult, CrmActionStagePlan } from "../model/types";
import { stagePlanNextValue } from "./stage-plan";

function recordTitle(entity: Entity, record: EntityRecord): string {
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const name = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  return name || "Без названия";
}

async function createOneRecord(
  entity: Entity,
  values: Record<string, string>,
  recordId?: string,
): Promise<EntityRecord> {
  const result = await createErRecord({
    entityId: entity.id,
    values,
    id: recordId ?? null,
  });
  if (result.status !== "ok" || !result.record) {
    throw new Error("Не удалось создать запись");
  }
  return toEntityRecord(result.record);
}

export async function createRecordsFromActions(options: {
  role: Role | null | undefined;
  entity: Entity;
  entities: readonly Entity[];
  values: Record<string, string>;
  recordId?: string;
  password?: string;
  advance: boolean;
  stagePlan: CrmActionStagePlan | null;
}): Promise<CrmActionCreateResult> {
  const {
    role,
    entity,
    entities,
    values,
    recordId,
    password,
    advance,
    stagePlan,
  } = options;

  const created: EntityRecord[] = [];
  if (entity.systemKey === SYSTEM_ENTITY_KEY_USERS) {
    if (!isSupabaseConfigured) {
      throw new Error("Создание пользователя доступно только с сервером");
    }
    const nextPassword = password?.trim() ?? "";
    if (nextPassword.length < 6) {
      throw new Error("Пароль должен быть не короче 6 символов");
    }
    created.push(
      await inviteSystemUser({
        values: {
          ...values,
          [SYSTEM_USERS_FIELD_ROLE_ID]:
            values[SYSTEM_USERS_FIELD_ROLE_ID] || ROLE_EMPLOYEE_ID,
        },
        password: nextPassword,
      }),
    );
    invalidateErEntityRecords(
      entity.id,
      created.map((item) => item.id),
    );
  } else {
    const payloads = expandUserSpawnRecordValues(entity, values);
    for (let index = 0; index < payloads.length; index += 1) {
      created.push(
        await createOneRecord(
          entity,
          payloads[index]!,
          index === 0 ? recordId : undefined,
        ),
      );
    }
  }

  let advanced = false;
  let advanceBlocked = false;
  const nextValue = stagePlan ? stagePlanNextValue(stagePlan) : null;
  const canAdvance =
    advance &&
    Boolean(stagePlan && nextValue) &&
    canEntity(role, entity.id, "update", entities);

  if (canAdvance && stagePlan && nextValue) {
    const field = entity.fields.find((item) => item.id === stagePlan.fieldId);
    if (field) {
      let allMoved = true;
      for (const record of created) {
        try {
          const moved = await applyRecordListChange(
            entity,
            record,
            field,
            nextValue,
            [...entities],
          );
          if (!moved) allMoved = false;
        } catch {
          allMoved = false;
        }
      }
      advanced = allMoved;
      advanceBlocked = !allMoved;
    }
  }

  return {
    entityId: entity.id,
    entityName: entity.name.trim() || entity.namePlural.trim() || "Запись",
    records: created.map((record) => ({
      id: record.id,
      title: recordTitle(entity, record),
    })),
    advanced,
    advanceBlocked,
  };
}
