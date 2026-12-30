import { callEr } from "@/entities/entity";

export type TkpSendToCustomerInput = {
  revisionId: string;
  /** ISO timestamps, stored as given. */
  sentAt: string;
  nextCallAt: string;
  /** Open «Зафиксировать отправку» task of the record, when fixed from it. */
  taskId: string | null;
};

export type TkpSendToCustomerResult = {
  recordId: string;
  /** Open send task the browser completes with `outcomeId`. */
  openTaskId: string | null;
  outcomeId: string | null;
};

/**
 * Fix the send in one server command: checks, the TKP send keys, «Отправлено»
 * (no open send task) and the lead stage. Throws the refusal text.
 */
export function fixTkpSendToCustomer(
  recordId: string,
  input: TkpSendToCustomerInput,
): Promise<TkpSendToCustomerResult> {
  return callEr<TkpSendToCustomerResult>("tkp_fix_send_to_customer", {
    p_record_id: recordId,
    p_input: input,
    p_request_id: crypto.randomUUID(),
  });
}
