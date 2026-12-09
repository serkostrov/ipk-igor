import { useMemo, useSyncExternalStore } from "react";
import {
  isEntityDaysCountStoredValue,
  useEntityValueContext,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import {
  getWorkCalendarConfig,
  subscribeWorkCalendarConfig,
} from "@/entities/work-calendar";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { extractIsoDate } from "@/shared/lib/business-days";
import {
  configuredField,
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  readConfiguredIds,
  subscribeContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  firstRelationId,
  readNumber,
  readRaw,
} from "../../deal-card/model/deal-data";
import { dateOrDash } from "../../deal-card/model/format";
import { readDaysCountPeriod } from "../model/days-period";
import {
  shiftPaymentPeriodDays,
  toNextPaymentWorkingDay,
} from "../model/payment-working-days";
import type { DaysKind } from "../model/types";

export type DetailsPostpayDateDisplay = {
  /** Field group name (e.g. «Постоплата») resolved from the deferral field. */
  groupName: string;
  colSpan?: number | string;
  label: string;
  value: string;
  isoDate: string | null;
};

function readPeriod(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord | undefined,
  daysField: EntityField | null,
  kindField: EntityField | null,
  businessOptionId: string | undefined,
): { days: number; kind: DaysKind } | null {
  if (!record || !daysField) return null;
  const raw = record.values[daysField.id];
  if (daysField.type === "daysCount" || isEntityDaysCountStoredValue(raw)) {
    return readDaysCountPeriod(raw);
  }
  if (!(raw ?? "").trim()) return null;
  const amount = Math.max(
    0,
    Math.round(readNumber(ctx, entity, record, daysField) ?? 0),
  );
  let kind: DaysKind = "calendar";
  if (kindField && businessOptionId) {
    if (
      readConfiguredIds(ctx, entity, record, kindField).includes(
        businessOptionId,
      )
    ) {
      kind = "business";
    }
  }
  return { days: amount, kind };
}

/**
 * Computes the planned postpay date («Окончание этапа + приёмка + отсрочка»,
 * ст. 191 / 193 ГК РФ + work calendar) for a «Детали оплаты» record when the
 * parent contract stage uses «Частичный аванс» or «Постоплата».
 */
export function useDetailsPostpayDate(input: {
  entity: Entity;
  record: EntityRecord;
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): DetailsPostpayDateDisplay | null {
  const { entity, record, parentEntity, parentRecord } = input;
  const ctx = useEntityValueContext();
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const workCalendar = useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarConfig,
    getWorkCalendarConfig,
  );
  const settingsState = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);

  return useMemo(() => {
    void workCalendar;
    const settings =
      settingsState.status === "ready" ? settingsState.value : null;
    if (!settings || settings.detailsEntityId !== entity.id) return null;

    const stageEntity =
      parentEntity?.id === settings.stageEntityId
        ? parentEntity
        : (ctx.entityById.get(settings.stageEntityId) ?? null);
    if (!stageEntity) return null;

    const stageLinkField = configuredField(entity, settings.details.stage);
    const linkedStageId = firstRelationId(record, stageLinkField);
    const stageRecord =
      parentEntity?.id === settings.stageEntityId && parentRecord
        ? parentRecord
        : linkedStageId
          ? ctx.getRecord(stageEntity.id, linkedStageId)
          : undefined;
    if (!stageRecord) return null;

    const orderField = configuredField(stageEntity, settings.stage.order);
    const order = readConfiguredIds(
      ctx,
      stageEntity,
      stageRecord,
      orderField,
    )[0];
    const hasPostpay =
      order === settings.order.mixed || order === settings.order.postpay;
    if (!hasPostpay) return null;

    const deferralField = configuredField(entity, settings.details.deferral);
    const groupName = deferralField?.group?.trim() ?? "";
    if (!groupName) return null;

    const endDate = extractIsoDate(
      readRaw(stageRecord, configuredField(stageEntity, settings.stage.end)),
    );
    if (!endDate) {
      return {
        groupName,
        colSpan: deferralField?.colSpan,
        label: "Дата постоплаты",
        value: "—",
        isoDate: null,
      };
    }

    const acceptance =
      readPeriod(
        ctx,
        entity,
        record,
        configuredField(entity, settings.details.acceptance),
        configuredField(entity, settings.details.acceptanceKind),
        settings.details.businessAcceptance,
      ) ??
      readPeriod(
        ctx,
        stageEntity,
        stageRecord,
        configuredField(stageEntity, settings.stage.acceptance),
        configuredField(stageEntity, settings.stage.acceptanceKind),
        settings.stage.businessAcceptance,
      );
    const deferral = readPeriod(
      ctx,
      entity,
      record,
      deferralField,
      configuredField(entity, settings.details.deferralKind),
      settings.details.businessDays,
    );

    const accepted = shiftPaymentPeriodDays(
      endDate,
      acceptance?.days ?? 0,
      acceptance?.kind ?? "calendar",
    );
    const due = toNextPaymentWorkingDay(
      shiftPaymentPeriodDays(
        accepted,
        deferral?.days ?? 0,
        deferral?.kind ?? "calendar",
      ),
    );

    return {
      groupName,
      colSpan: deferralField?.colSpan,
      label: "Дата постоплаты",
      value: dateOrDash(due),
      isoDate: due,
    };
  }, [
    ctx,
    entity,
    parentEntity,
    parentRecord,
    record,
    settingsState,
    workCalendar,
  ]);
}
