/**
 * Template required fields must apply on every outcome completion.
 * Run: npx --yes vite-node src/entities/automation/model/completion-field-access.hop.test.ts
 */
import {
  emptyAutomationOutcomeFieldAccess,
  mergeAutomationFieldAccessForCompletion,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const template = emptyAutomationOutcomeFieldAccess();
  template.requiredFieldIds = ["field-payment-date"];
  template.relatedRequiredIds = ["rel-assignee"];
  template.relatedVisibleFields = [
    {
      id: "rel-assignee",
      relationFieldId: "field-link",
      fieldId: "field-user",
    },
  ];

  const outcome = emptyAutomationOutcomeFieldAccess();
  outcome.requiredFieldIds = ["field-cost-article"];
  outcome.visibleFieldIds = ["field-cost-article"];

  const merged = mergeAutomationFieldAccessForCompletion(template, outcome);
  assert(
    merged.requiredFieldIds.includes("field-payment-date"),
    "template required date must block completion",
  );
  assert(
    merged.requiredFieldIds.includes("field-cost-article"),
    "outcome required must remain",
  );
  assert(
    merged.relatedRequiredIds.includes("rel-assignee"),
    "template related required must block completion",
  );

  const emptyTemplate = mergeAutomationFieldAccessForCompletion(null, outcome);
  assert(
    emptyTemplate.requiredFieldIds.length === 1 &&
      emptyTemplate.requiredFieldIds[0] === "field-cost-article",
    "null template keeps outcome required",
  );

  console.log("completion-field-access.hop.test.ts: ok");
}

main();
