import { cn } from "@/shared/lib/cn";
import { isEmptyRichText, richTextToPlainText } from "@/shared/lib/rich-text";
import { getEntityDeadlineState } from "../model/deadline";
import {
  formatRecordFieldValue,
  getRecordFieldNumber,
  resolveRecordFieldCells,
  type EntityValueContext,
} from "../model/field-value";
import {
  isEntityFormulaDateField,
  isEntityNumericFieldType,
  parseEntityRelationGroups,
} from "../model/field";
import type {
  Entity,
  EntityField,
  EntityNumberSignColor,
  EntityRecord,
} from "../model/types";
import { DeadlineChip } from "./DeadlineChip";
import { ProgressValue } from "./ProgressValue";
import { RecordFileValue } from "./RecordFileValue";
import { RelationGroupsRecordValue } from "./RelationGroupsRecordValue";

/**
 * Read-only display of a field value: progress bars, deadline chips and
 * computed values (formula / rollup / lookup / dependencies).
 */
export function RecordValue({
  ctx,
  entity,
  record,
  field,
  className,
}: {
  ctx: EntityValueContext;
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
  className?: string;
}) {
  if (field.numberDisplay === "progress" && !isEntityFormulaDateField(field)) {
    return (
      <ProgressValue
        value={getRecordFieldNumber(ctx, entity, record, field)}
        className={className}
      />
    );
  }

  if (field.type === "file") {
    return (
      <RecordFileValue value={record.values[field.id]} className={className} />
    );
  }

  if (field.type === "relationGroups") {
    return (
      <RelationGroupsRecordValue
        ctx={ctx}
        entity={entity}
        record={record}
        field={field}
        className={className}
      />
    );
  }

  // Lookup of a related relationGroups — live chips (updates when related fills).
  if (field.type === "lookup") {
    const groupsCell = resolveRecordFieldCells(ctx, entity, record, field).find(
      (cell) =>
        cell.field.type === "relationGroups" &&
        parseEntityRelationGroups(cell.record.values[cell.field.id] ?? "")
          .length > 0,
    );
    if (groupsCell) {
      return (
        <RelationGroupsRecordValue
          ctx={ctx}
          entity={groupsCell.entity}
          record={groupsCell.record}
          field={groupsCell.field}
          className={className}
        />
      );
    }
  }

  const lookupTextarea =
    field.type === "lookup"
      ? resolveRecordFieldCells(ctx, entity, record, field).some(
          (cell) => cell.field.type === "textarea",
        )
      : false;
  const multiline = field.type === "textarea" || lookupTextarea;

  const formatted = formatRecordFieldValue(ctx, entity, record, field);
  const text =
    field.type === "textarea"
      ? isEmptyRichText(record.values[field.id] ?? "")
        ? "—"
        : richTextToPlainText(record.values[field.id] ?? "")
      : formatted;
  const empty = text === "—" || text.trim().length === 0;

  if (field.type === "datetime" && field.deadline) {
    const state = getEntityDeadlineState(
      entity,
      record,
      field,
      ctx.entities,
      ctx.today,
    );
    return (
      <span
        className={cn("flex min-w-0 items-center gap-1.5", className)}
        title={empty ? undefined : text}
      >
        <span
          className={cn(
            "truncate text-sm",
            empty ? "text-muted-foreground/70" : "text-foreground",
          )}
        >
          {text}
        </span>
        <DeadlineChip state={state} />
      </span>
    );
  }

  // Multi-line fields must wrap in task «Для просмотра» and record cards —
  // never clamp to a single truncated line.
  if (multiline) {
    return (
      <p
        className={cn(
          "whitespace-pre-wrap break-words text-sm leading-relaxed",
          empty ? "text-muted-foreground/70" : "text-foreground",
          className,
        )}
      >
        {text}
      </p>
    );
  }

  // Formula keeps proportional digits (same look as lookups / plain text).
  const numeric =
    isEntityNumericFieldType(field.type) &&
    field.type !== "formula" &&
    !isEntityFormulaDateField(field);
  const signClass =
    field.numberSignColor && !isEntityFormulaDateField(field)
      ? getSignClass(
          field.numberSignColor,
          getRecordFieldNumber(ctx, entity, record, field),
        )
      : null;
  return (
    <span
      className={cn(
        "block truncate text-sm",
        empty ? "text-muted-foreground/70" : (signClass ?? "text-foreground"),
        numeric && "tabular-nums",
        className,
      )}
      title={empty ? undefined : text}
    >
      {text}
    </span>
  );
}

function getSignClass(color: EntityNumberSignColor, value: number | null) {
  if (value == null || value === 0) return null;
  const positiveRed = color === "positiveRed";
  return value > 0 === positiveRed ? "text-[#dc2626]" : "text-[#16a34a]";
}
