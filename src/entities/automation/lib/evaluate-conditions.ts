import type {
  AutomationConditionNode,
  AutomationConditionRule,
  AutomationConditions,
} from "../model/conditions";
import { folderHasFiles, folderIsEmpty } from "./folder-files-condition";
import {
  collectRelationGroupsLeafIds,
  createEntityDraftRecord,
  getEntityValueContext,
  getRecordFieldIds,
  parseEntityRelationGroups,
  serializeEntityRelationIds,
  type Entity,
} from "@/entities/entity";

export type AutomationConditionEvalContext = {
  /** Current field values of the record under test. */
  values: Record<string, string | undefined>;
  /** Previous values (for fieldChanged / fieldTransition). */
  previousValues?: Record<string, string | undefined>;
  /** When set with `entities`, lookup fields are resolved like in the UI. */
  entityId?: string | null;
  entities?: Entity[];
};

/**
 * Lookup fields (e.g. «Отдел менеджера») are not stored under their own key —
 * materialize resolved ids so equals/in conditions match the UI.
 * `relationGroups` trees are flattened to leaf record ids (Отделы) for the
 * same reason — comparison uses ids, not the nested JSON.
 */
export function enrichAutomationValuesForLookups(
  values: Record<string, string | undefined>,
  entity: Entity,
  entities: Entity[],
): Record<string, string | undefined> {
  const lookups = entity.fields.filter((field) => field.type === "lookup");
  const groupFields = entity.fields.filter(
    (field) => field.type === "relationGroups",
  );
  if (lookups.length === 0 && groupFields.length === 0) return values;

  const ctx = getEntityValueContext(entities);
  const recordValues: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value != null) recordValues[key] = value;
  }
  const record = createEntityDraftRecord(recordValues);
  let next: Record<string, string | undefined> | null = null;

  for (const field of lookups) {
    const ids = getRecordFieldIds(ctx, entity, record, field);
    if (ids.length === 0) continue;
    const encoded =
      ids.length === 1 ? ids[0]! : serializeEntityRelationIds(ids);
    if ((values[field.id] ?? "") === encoded) continue;
    if (!next) next = { ...values };
    next[field.id] = encoded;
  }

  for (const field of groupFields) {
    const raw = values[field.id] ?? "";
    const ids = collectRelationGroupsLeafIds(parseEntityRelationGroups(raw));
    if (ids.length === 0) continue;
    const encoded =
      ids.length === 1 ? ids[0]! : serializeEntityRelationIds(ids);
    if (raw === encoded) continue;
    if (!next) next = { ...values };
    next[field.id] = encoded;
  }

  return next ?? values;
}

function withLookupValues(
  ctx: AutomationConditionEvalContext,
): AutomationConditionEvalContext {
  const entityId = ctx.entityId?.trim();
  const entities = ctx.entities;
  if (!entityId || !entities?.length) return ctx;
  const entity = entities.find((item) => item.id === entityId);
  if (!entity) return ctx;
  const values = enrichAutomationValuesForLookups(ctx.values, entity, entities);
  const previousValues = ctx.previousValues
    ? enrichAutomationValuesForLookups(ctx.previousValues, entity, entities)
    : ctx.previousValues;
  if (values === ctx.values && previousValues === ctx.previousValues) {
    return ctx;
  }
  return { ...ctx, values, previousValues };
}

function parseIds(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  } catch {
    // single id or comma-separated
  }
  if (raw.includes(",")) {
    return raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [raw.trim()];
}

/** Presence check aligned with SQL `notEmpty` / empty relation `[]`. */
function valueIsPresent(raw: string | undefined): boolean {
  const current = (raw ?? "").trim();
  if (!current) return false;
  return parseIds(current).length > 0;
}

function asNumber(raw: string | undefined): number | null {
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function matchRule(
  rule: AutomationConditionRule,
  ctx: AutomationConditionEvalContext,
): boolean {
  const current = ctx.values[rule.fieldId] ?? "";
  const previous = ctx.previousValues?.[rule.fieldId] ?? "";
  const currentIds = parseIds(current);
  const wanted = rule.values ?? (rule.value ? [rule.value] : []);

  switch (rule.operator) {
    case "empty":
      return !valueIsPresent(current);
    case "notEmpty":
      return valueIsPresent(current);
    case "equals":
      return (
        current === (rule.value ?? "") || currentIds.includes(rule.value ?? "")
      );
    case "notEquals":
      return (
        current !== (rule.value ?? "") && !currentIds.includes(rule.value ?? "")
      );
    case "contains":
      return current
        .toLocaleLowerCase("ru")
        .includes((rule.value ?? "").toLocaleLowerCase("ru"));
    case "notContains":
      return !current
        .toLocaleLowerCase("ru")
        .includes((rule.value ?? "").toLocaleLowerCase("ru"));
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const left = asNumber(current);
      const right = asNumber(rule.value);
      if (left == null || right == null) return false;
      if (rule.operator === "gt") return left > right;
      if (rule.operator === "gte") return left >= right;
      if (rule.operator === "lt") return left < right;
      return left <= right;
    }
    case "in":
      return wanted.some((id) => currentIds.includes(id) || current === id);
    case "notIn":
      return !wanted.some((id) => currentIds.includes(id) || current === id);
    case "includesAny":
      return wanted.some((id) => currentIds.includes(id));
    case "includesAll":
      return wanted.every((id) => currentIds.includes(id));
    case "true":
      return current === "true";
    case "false":
      return current !== "true";
    case "fieldChanged":
      return current !== previous;
    case "fieldTransition": {
      let from: string | undefined;
      let to: string | undefined;
      if (rule.value) {
        try {
          const parsed = JSON.parse(rule.value) as {
            from?: string;
            to?: string;
          };
          from = parsed.from;
          to = parsed.to;
        } catch {
          to = rule.value;
        }
      }
      if (from != null && from !== "" && previous !== from) return false;
      if (
        to != null &&
        to !== "" &&
        current !== to &&
        !currentIds.includes(to)
      ) {
        return false;
      }
      return current !== previous;
    }
    case "folderHasFiles":
      return folderHasFiles(current, rule.value ?? "");
    case "folderEmpty":
      return folderIsEmpty(current, rule.value ?? "");
  }
}

/**
 * Empty nested groups are UI placeholders — they must not count as a match.
 * Otherwise `match: "any"` + empty group always wins (e.g. payment-request
 * Draft → «Проверка Глав. бух.» for every initiator role).
 */
function isMeaningfulConditionNode(node: AutomationConditionNode): boolean {
  if (node.kind === "group") {
    return node.rules.some(isMeaningfulConditionNode);
  }
  return true;
}

function matchNode(
  node: AutomationConditionNode,
  ctx: AutomationConditionEvalContext,
): boolean {
  if (node.kind === "group") {
    const rules = node.rules.filter(isMeaningfulConditionNode);
    if (rules.length === 0) return false;
    return node.match === "any"
      ? rules.some((rule) => matchNode(rule, ctx))
      : rules.every((rule) => matchNode(rule, ctx));
  }
  return matchRule(node, ctx);
}

/** Empty rules always match (no constraint). Empty nested groups are ignored. */
export function matchAutomationConditions(
  conditions: AutomationConditions | null | undefined,
  ctx: AutomationConditionEvalContext,
): boolean {
  if (!conditions) return true;
  const rules = conditions.rules.filter(isMeaningfulConditionNode);
  if (rules.length === 0) return true;
  const resolved = withLookupValues(ctx);
  return conditions.match === "any"
    ? rules.some((node) => matchNode(node, resolved))
    : rules.every((node) => matchNode(node, resolved));
}
