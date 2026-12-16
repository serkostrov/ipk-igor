/**
 * Stable journal ids for mirrored automation timer sessions.
 * Run: npx --yes vite-node src/entities/automation/lib/sync-task-session-to-journal.hop.test.ts
 */
import { journalEntryIdForAutomationSession } from "./sync-task-session-to-journal";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  assert(
    journalEntryIdForAutomationSession("ats-abc-123") === "record-atj-abc-123",
    "strips ats- prefix",
  );
  assert(
    journalEntryIdForAutomationSession("session-9") === "record-atj-session-9",
    "keeps non-ats ids intact under prefix",
  );
  assert(
    journalEntryIdForAutomationSession("  ") === "",
    "blank session id yields empty entry id",
  );
  assert(
    journalEntryIdForAutomationSession("ats-abc-123") ===
      journalEntryIdForAutomationSession("ats-abc-123"),
    "idempotent id",
  );
  console.log("sync-task-session-to-journal.hop.test.ts: ok");
}

main();
