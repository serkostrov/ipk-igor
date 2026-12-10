import {
  SYSTEM_USERS_FIELD_NAME_ID,
  findBranchesEntity,
  findCitiesEntity,
  findUserCityField,
  getEntityFieldListOptions,
  getEntityValueContext,
  getSystemUsersEntity,
  resolveRelationRecordLabel,
  type Entity,
} from "@/entities/entity";
import type {
  FeedPollAudienceMode,
  FeedPollAudienceTarget,
} from "../model/types";

export function resolveFeedAuthorName(
  entities: readonly Entity[],
  authUserId: string,
): string {
  const users = getSystemUsersEntity(entities);
  if (!users) return authUserId.slice(0, 8);
  const record = getEntityValueContext(entities)
    .getRecords(users.id)
    .find((item) => item.authUserId?.trim() === authUserId);
  const name = record?.values[SYSTEM_USERS_FIELD_NAME_ID]?.trim();
  return name || authUserId.slice(0, 8);
}

export function resolveLegalEntityLabel(
  entities: readonly Entity[],
  legalEntityId: string,
  legalEntitiesEntityId: string | null,
): string {
  if (!legalEntitiesEntityId) return legalEntityId.slice(0, 8);
  const entity = entities.find((item) => item.id === legalEntitiesEntityId);
  return (
    resolveRelationRecordLabel(
      entity,
      legalEntityId,
      entities,
      getEntityValueContext(entities),
    )?.trim() || legalEntityId.slice(0, 8)
  );
}

export function resolveBranchLabel(
  entities: readonly Entity[],
  branchId: string,
): string {
  const branches = findBranchesEntity(entities);
  if (!branches) return branchId.slice(0, 8);
  return (
    resolveRelationRecordLabel(
      branches,
      branchId,
      entities,
      getEntityValueContext(entities),
    )?.trim() || branchId.slice(0, 8)
  );
}

export function resolveCityLabel(
  entities: readonly Entity[],
  cityId: string,
): string {
  const field = findUserCityField(entities);
  if (field?.type === "list") {
    const option = getEntityFieldListOptions(field, entities).find(
      (item) => item.id === cityId,
    );
    if (option?.name.trim()) return option.name.trim();
  }
  const cities = findCitiesEntity(entities);
  if (cities) {
    return (
      resolveRelationRecordLabel(
        cities,
        cityId,
        entities,
        getEntityValueContext(entities),
      )?.trim() || cityId.slice(0, 8)
    );
  }
  return cityId.slice(0, 8);
}

export function describeFeedPollAudience(input: {
  entities: readonly Entity[];
  mode: FeedPollAudienceMode;
  targets: readonly FeedPollAudienceTarget[];
  eligibleCount: number;
  legalEntitiesEntityId: string | null;
}): { modeLabel: string; targetLabels: string[]; countLabel: string } {
  const countLabel =
    input.eligibleCount > 0
      ? `${input.eligibleCount} ${pluralParticipants(input.eligibleCount)}`
      : "участники не заданы";

  if (input.mode === "branches") {
    const labels = input.targets
      .filter((item) => item.kind === "branch")
      .map((item) => resolveBranchLabel(input.entities, item.id));
    return {
      modeLabel: "Филиалы",
      targetLabels: labels,
      countLabel,
    };
  }
  if (input.mode === "employees") {
    const labels = input.targets
      .filter((item) => item.kind === "employee")
      .map((item) => resolveFeedAuthorName(input.entities, item.id));
    return {
      modeLabel: "Сотрудники",
      targetLabels: labels,
      countLabel,
    };
  }
  const labels = input.targets
    .filter((item) => item.kind === "legal_entity")
    .map((item) =>
      resolveLegalEntityLabel(
        input.entities,
        item.id,
        input.legalEntitiesEntityId,
      ),
    );
  return {
    modeLabel: labels.length === 0 ? "Все юрлица" : "Юрлица",
    targetLabels: labels,
    countLabel,
  };
}

function pluralParticipants(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "участник";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return "участника";
  }
  return "участников";
}
