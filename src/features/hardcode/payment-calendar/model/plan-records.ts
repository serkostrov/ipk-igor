import {
  isEntityNameField,
  type Entity,
  type EntityRecord,
  type EntityTimelineSetup,
} from "@/entities/entity";
import { configuredField } from "../../deal-card/model/contract-payment-settings";
import type { PaymentCalendarSources } from "../match";
import type { PaymentRow } from "./types";

function planValues(sources: PaymentCalendarSources, row: PaymentRow) {
  const { dds } = sources.settings;
  const { stage } = row;
  const values: Record<string, string> = { [dds.direction]: dds.income };
  if (stage.articleId) values[dds.article] = stage.articleId;
  if (stage.dealId) values[dds.deal] = stage.dealId;
  if (stage.legal) values[dds.legal] = stage.legal.id;
  if (stage.counterparty) values[dds.counterparty] = stage.counterparty.id;
  if (dds.contract && stage.contract) values[dds.contract] = stage.contract.id;
  if (dds.stage) values[dds.stage] = stage.id;
  return values;
}

/**
 * Planned payments as virtual ДДС records, so the DDS browse filters (search,
 * period, legal entity, counterparty…) apply to plan and fact the same way.
 */
export function createPlanRecordFactory(
  entity: Entity,
  sources: PaymentCalendarSources,
  setup: EntityTimelineSetup | null,
): (row: PaymentRow) => EntityRecord {
  const startField =
    setup?.startField ?? configuredField(entity, sources.settings.dds.date);
  const endField = setup?.endField ?? startField;
  const amountField =
    setup?.labelField ?? configuredField(entity, sources.settings.dds.gross);
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  return (row) => {
    const { stage } = row;
    const values = planValues(sources, row);
    const date = row.dueDate ? `${row.dueDate}T00:00` : "";
    if (startField) values[startField.id] = date;
    if (endField) values[endField.id] = date;
    if (amountField) values[amountField.id] = String(row.amount);
    if (nameField) {
      values[nameField.id] = [stage.contract?.name, stage.name]
        .filter(Boolean)
        .join(" · ");
    }
    return {
      id: `plan:${row.key}`,
      values,
      authUserId: null,
      createdBy: null,
      schemaVersion: 1,
    };
  };
}

export function paymentReceiptPreset(
  entity: Entity,
  sources: PaymentCalendarSources,
  row: PaymentRow,
  date: string,
) {
  const values = planValues(sources, row);
  const amount = configuredField(entity, sources.settings.dds.gross);
  const dateField = configuredField(entity, sources.settings.dds.date);
  const name = entity.fields.find(isEntityNameField);
  if (name)
    values[name.id] = [row.stage.contract?.name, row.stage.name]
      .filter(Boolean)
      .join(" · ");
  if (amount) values[amount.id] = String(row.remaining);
  if (dateField) values[dateField.id] = date + "T00:00";
  return values;
}

/** Keep only fields shared by the selected plans, preserving manual input. */
export function reconcileReceiptPreset(
  entity: Entity,
  values: Record<string, string>,
  previous: Record<string, string>,
  presets: Record<string, string>[],
  firstSelection: boolean,
) {
  const patch: Record<string, string> = {};
  const automatic: Record<string, string> = {};
  for (const field of entity.fields) {
    // Keep the operation amount/date when changing the allocation split.
    const describesPlan =
      field.type === "relation" ||
      field.type === "belonging" ||
      isEntityNameField(field);
    if (!describesPlan && !firstSelection) continue;
    const id = field.id;
    if (values[id]?.trim() && values[id] !== previous[id]) continue;
    const value = presets[0]?.[id] ?? "";
    if (value && presets.every((preset) => preset[id] === value)) {
      patch[id] = value;
      automatic[id] = value;
    } else if (previous[id] && describesPlan) {
      patch[id] = "";
    }
  }
  return { patch, automatic };
}
