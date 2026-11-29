/**
 * Soft approval progress patches.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/lib/register-tkp-approval-hook.test.ts
 */
import {
  buildTkpApprovalApprovePatch,
  buildTkpApprovalReturnPatch,
  buildTkpApprovalResubmitPatch,
  parseTkpApprovalStep,
  TKP_APPROVAL_RETURN_TO_STEP_KEY,
} from "./tkp-approval-progress";
import { TKP_APPROVAL_REVISION_KEY } from "./tkp-approval";

function assertSame(actual: unknown, expected: unknown, message?: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(
      message ? `${message}: ${left} !== ${right}` : `${left} !== ${right}`,
    );
  }
}

{
  const values = {
    [TKP_APPROVAL_REVISION_KEY]: "rev-1",
    __tkp_approval_step__: "gip",
  };
  const patch = buildTkpApprovalApprovePatch({
    values,
    step: "gip",
    revisionId: "rev-1",
  });
  assertSame(parseTkpApprovalStep(patch), "commercial", "approve advances");
}

{
  const values = {
    [TKP_APPROVAL_REVISION_KEY]: "rev-1",
    __tkp_approval_step__: "director",
  };
  const patch = buildTkpApprovalReturnPatch({
    values,
    step: "director",
    revisionId: "rev-1",
    comment: "Нужна правка",
  });
  assertSame(parseTkpApprovalStep(patch), "director", "return keeps step");
  assertSame(
    patch[TKP_APPROVAL_RETURN_TO_STEP_KEY],
    "director",
    "return_to set",
  );
}

{
  const values = {
    [TKP_APPROVAL_RETURN_TO_STEP_KEY]: "director",
  };
  const patch = buildTkpApprovalResubmitPatch({
    values,
    revisionId: "rev-2",
  });
  assertSame(parseTkpApprovalStep(patch), "director", "resubmit jumps");
  assertSame(patch[TKP_APPROVAL_RETURN_TO_STEP_KEY], "", "return_to cleared");
}

console.log("register-tkp-approval-hook.test.ts: ok");
