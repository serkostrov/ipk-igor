/**
 * «Зафиксировать отправку» ТКП (ТЗ §8 / ТК-16): which task / stage shows the
 * send panel, and the send soft keys. Checks and writes are the server command
 * `tkp_fix_send_to_customer` (api/tkp-send-api.ts).
 */

import {
  getEntityConfig,
  getEntityFieldListOptions,
  isTkpAnalysisEntity,
  resolveEntityListOptionName,
  type Entity,
} from "@/entities/entity";
import { findTkpStatusField } from "./tkp-approval";

export const TKP_SEND_REVISION_KEY = "__tkp_sent_revision_id__";
export const TKP_SEND_AT_KEY = "__tkp_sent_at__";
export const TKP_SEND_CALL_AT_KEY = "__tkp_next_call_at__";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/**
 * Stage «Готово к отправке заказчику» / similar — not yet sent.
 * «Отправлено заказчику» is the next stage (customer decision) and must not
 * match, or «Решение заказчика» wrongly mounts the send panel and hides
 * outcome buttons.
 */
export function isTkpReadyToSendStageName(name: string): boolean {
  const normalized = normalizeName(name);
  if (!normalized) return false;
  // Past tense «отправл*» = already sent (decision stage), not ready-to-send.
  if (normalized.includes("отправл")) return false;
  if (normalized.includes("отправ") && normalized.includes("заказчик")) {
    return true;
  }
  return normalized.includes("готов") && normalized.includes("отправ");
}

export function isTkpReadyToSendOptionId(
  hostEntity: Entity,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  const id = optionId.trim();
  if (!id || !isTkpAnalysisEntity(hostEntity)) return false;
  const statusField = findTkpStatusField(hostEntity);
  if (!statusField) return isTkpReadyToSendStageName(id);
  const name = resolveEntityListOptionName(statusField, id, entities);
  if (isTkpReadyToSendStageName(name)) return true;
  const options = getEntityFieldListOptions(statusField, entities);
  const hit = options.find((option) => option.id === id);
  return isTkpReadyToSendStageName(hit?.name ?? "");
}

/**
 * Step 13 — manager «Зафиксировать отправку заказчику».
 * Embeds TkpSendToCustomerPanel (dates + fix send).
 */
export function isTkpSendToCustomerAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId && isTkpReadyToSendOptionId(entity, optionId, entities)) {
    return true;
  }

  const name = normalizeName(options.taskName ?? "");
  if (!name || name.includes("переход")) return false;
  // Name fallback: only the fix-send task. Do not match «Решение заказчика»
  // or other customer-facing wording that shares «заказчик».
  return name.includes("зафиксировать") && name.includes("отправ");
}
