import { readVisibleEntityRecords } from "@/entities/access";
import {
  collectAuthUserIdsForBranches,
  collectRecordLegalEntityIds,
  ensureEntityRecords,
  findBranchesEntity,
  findLegalEntitiesEntity,
  getEntityConfig,
  getSystemUsersEntity,
  SYSTEM_USERS_FIELD_NAME_ID,
  type Entity,
} from "@/entities/entity";
import type {
  FeedPollAudienceMode,
  FeedPollAudienceTarget,
} from "../model/types";

export type FeedPollAudiencePreview = {
  eligibleUserIds: string[];
  eligibleCount: number;
  sampleNames: string[];
};

function liveEntity(entityId: string): Entity | undefined {
  return getEntityConfig().entities.find((item) => item.id === entityId);
}

async function listActiveUsers(entities: readonly Entity[]) {
  const users = getSystemUsersEntity(entities);
  if (!users) return [];
  await ensureEntityRecords(users.id);
  const live = liveEntity(users.id) ?? users;
  return (await readVisibleEntityRecords(live)).filter((record) =>
    Boolean(record.authUserId?.trim()),
  );
}

function userName(record: {
  values: Record<string, string>;
  authUserId?: string | null;
}): string {
  return (
    record.values[SYSTEM_USERS_FIELD_NAME_ID]?.trim() ||
    record.authUserId?.trim()?.slice(0, 8) ||
    "Без имени"
  );
}

/**
 * Expand poll audience targets to auth user ids (for publish + compose preview).
 */
export async function expandFeedPollAudience(input: {
  entities: readonly Entity[];
  mode: FeedPollAudienceMode;
  targets: readonly FeedPollAudienceTarget[];
}): Promise<FeedPollAudiencePreview> {
  const users = await listActiveUsers(input.entities);
  const byAuth = new Map(
    users
      .map((record) => {
        const authUserId = record.authUserId?.trim();
        return authUserId ? ([authUserId, record] as const) : null;
      })
      .filter((item): item is readonly [string, (typeof users)[number]] =>
        Boolean(item),
      ),
  );
  const byRecordId = new Map(users.map((record) => [record.id, record]));

  const eligible = new Set<string>();

  if (input.mode === "employees") {
    for (const target of input.targets) {
      if (target.kind !== "employee") continue;
      const id = target.id.trim();
      if (!id) continue;
      if (byAuth.has(id)) {
        eligible.add(id);
        continue;
      }
      const record = byRecordId.get(id);
      const authUserId = record?.authUserId?.trim();
      if (authUserId) eligible.add(authUserId);
    }
  } else if (input.mode === "branches") {
    const branchIds = input.targets
      .filter((item) => item.kind === "branch")
      .map((item) => item.id.trim())
      .filter(Boolean);
    const branches = findBranchesEntity(input.entities);
    if (branches) await ensureEntityRecords(branches.id);
    for (const id of await collectAuthUserIdsForBranches(
      getEntityConfig().entities,
      branchIds,
    )) {
      if (byAuth.has(id)) eligible.add(id);
    }
  } else {
    const legal = findLegalEntitiesEntity(input.entities);
    const usersEntity = getSystemUsersEntity(input.entities);
    const legalIds = new Set(
      input.targets
        .filter((item) => item.kind === "legal_entity")
        .map((item) => item.id.trim())
        .filter(Boolean),
    );
    if (legal) await ensureEntityRecords(legal.id);
    const liveUsers = usersEntity
      ? (liveEntity(usersEntity.id) ?? usersEntity)
      : null;
    const liveEntities = getEntityConfig().entities;

    if (liveUsers && legal && legalIds.size > 0) {
      for (const record of users) {
        const authUserId = record.authUserId?.trim();
        if (!authUserId) continue;
        const linked = await collectRecordLegalEntityIds(
          liveUsers,
          record,
          legal.id,
          liveEntities,
        );
        if (linked.some((id) => legalIds.has(id))) eligible.add(authUserId);
      }
    } else if (legalIds.size === 0) {
      // Empty юрлица targets → every active user with auth id.
      for (const authUserId of byAuth.keys()) eligible.add(authUserId);
    }
  }

  const eligibleUserIds = [...eligible].sort();
  const sampleNames = eligibleUserIds
    .slice(0, 8)
    .map((id) => {
      const record = byAuth.get(id);
      return record ? userName(record) : id.slice(0, 8);
    })
    .sort((a, b) => a.localeCompare(b, "ru"));

  return {
    eligibleUserIds,
    eligibleCount: eligibleUserIds.length,
    sampleNames,
  };
}
