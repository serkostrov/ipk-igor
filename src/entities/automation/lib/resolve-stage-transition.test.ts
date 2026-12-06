/**
 * Stage gateway: if / else-if / else resolution.
 * Run: npx --yes vite-node src/entities/automation/lib/resolve-stage-transition.test.ts
 */
import {
  createAutomationConditionId,
  emptyAutomationConditions,
  type AutomationConditions,
} from "../model/conditions";
import {
  createAutomationStageTransitionBranch,
  createAutomationStageTransitionId,
  normalizeAutomationStageTransition,
  type AutomationStageTransition,
} from "../model/types";
import {
  resolveStageLeaveDestination,
  resolveStageTransition,
} from "./resolve-stage-transition";

function equalsCondition(fieldId: string, value: string): AutomationConditions {
  return {
    version: 1,
    match: "all",
    rules: [
      {
        kind: "rule",
        id: createAutomationConditionId(),
        fieldId,
        operator: "equals",
        value,
      },
    ],
  };
}

function notEmptyCondition(fieldId: string): AutomationConditions {
  return {
    version: 1,
    match: "all",
    rules: [
      {
        kind: "rule",
        id: createAutomationConditionId(),
        fieldId,
        operator: "notEmpty",
      },
    ],
  };
}

function transition(
  partial: Pick<AutomationStageTransition, "fromOptionId" | "branches"> &
    Partial<Pick<AutomationStageTransition, "elseOptionId" | "id">>,
): AutomationStageTransition {
  return {
    id: partial.id ?? createAutomationStageTransitionId(),
    fromOptionId: partial.fromOptionId,
    branches: partial.branches,
    elseOptionId: partial.elseOptionId ?? "",
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// 1) Single branch + else (legacy behaviour)
{
  const gate = transition({
    fromOptionId: "draft",
    branches: [
      createAutomationStageTransitionBranch(
        "review",
        equalsCondition("role", "lead"),
      ),
    ],
    elseOptionId: "reject",
  });

  const allow = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "review",
    values: { role: "lead" },
  });
  assert(
    allow.kind === "allow" && allow.optionId === "review",
    "match → allow",
  );

  const redirect = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "review",
    values: { role: "other" },
  });
  assert(
    redirect.kind === "redirect" && redirect.optionId === "reject",
    "miss → else redirect",
  );
}

// 2) Else-if chain — first match wins
{
  const gate = transition({
    fromOptionId: "draft",
    branches: [
      createAutomationStageTransitionBranch(
        "commercial",
        equalsCondition("dept", "rko"),
        "РКО",
      ),
      createAutomationStageTransitionBranch(
        "link",
        equalsCondition("dept", "link"),
        "ЛИНК",
      ),
    ],
    elseOptionId: "default",
  });

  const first = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "commercial",
    values: { dept: "rko" },
  });
  assert(
    first.kind === "allow" && first.optionId === "commercial",
    "first branch wins",
  );

  const second = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "commercial",
    values: { dept: "link" },
  });
  assert(
    second.kind === "redirect" && second.optionId === "link",
    "second branch redirects",
  );

  const fallback = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "commercial",
    values: { dept: "other" },
  });
  assert(
    fallback.kind === "redirect" && fallback.optionId === "default",
    "else after else-if",
  );
}

// 3) Empty primary conditions → always allow (ignore else)
{
  const gate = transition({
    fromOptionId: "draft",
    branches: [
      createAutomationStageTransitionBranch(
        "next",
        emptyAutomationConditions(),
      ),
    ],
    elseOptionId: "other",
  });
  const result = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "next",
    values: {},
  });
  assert(
    result.kind === "allow" && result.optionId === "next",
    "unconditional primary allows",
  );
}

// 4) No else → block
{
  const gate = transition({
    fromOptionId: "draft",
    branches: [
      createAutomationStageTransitionBranch(
        "review",
        equalsCondition("ok", "yes"),
      ),
    ],
    elseOptionId: "",
  });
  const result = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "draft",
    toOptionId: "review",
    values: { ok: "no" },
  });
  assert(result.kind === "block", "no else → block");
}

// 5) Legacy normalize → resolve
{
  const legacy = normalizeAutomationStageTransition({
    id: "astr-legacy",
    fromOptionId: "a",
    toOptionId: "b",
    conditions: equalsCondition("x", "1"),
    elseOptionId: "c",
  });
  assert(legacy, "legacy normalizes");
  assert(legacy.branches.length === 1, "legacy becomes one branch");
  assert(legacy.branches[0]?.toOptionId === "b", "legacy primary to preserved");

  const ok = resolveStageTransition({
    transitions: [legacy],
    fromOptionId: "a",
    toOptionId: "b",
    values: { x: "1" },
  });
  assert(ok.kind === "allow", "legacy match allows");

  const miss = resolveStageTransition({
    transitions: [legacy],
    fromOptionId: "a",
    toOptionId: "b",
    values: { x: "0" },
  });
  assert(
    miss.kind === "redirect" && miss.optionId === "c",
    "legacy miss redirects to else",
  );
}

// 6) «заполнено» on relation — empty / [] → else, id → primary
{
  const gate = transition({
    fromOptionId: "manager",
    branches: [
      createAutomationStageTransitionBranch(
        "gip",
        notEmptyCondition("project"),
      ),
    ],
    elseOptionId: "gd",
  });

  const empty = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "manager",
    toOptionId: "gip",
    values: { project: "" },
  });
  assert(
    empty.kind === "redirect" && empty.optionId === "gd",
    "empty project → else",
  );

  const emptyArray = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "manager",
    toOptionId: "gip",
    values: { project: "[]" },
  });
  assert(
    emptyArray.kind === "redirect" && emptyArray.optionId === "gd",
    "[] project → else",
  );

  const filled = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "manager",
    toOptionId: "gip",
    values: { project: "proj-1" },
  });
  assert(
    filled.kind === "allow" && filled.optionId === "gip",
    "filled project → primary",
  );

  const leave = resolveStageLeaveDestination({
    transitions: [gate],
    fromOptionId: "manager",
    fallbackToOptionId: "gip",
    values: { project: "" },
  });
  assert(
    leave.kind === "redirect" && leave.optionId === "gd",
    "leave destination uses else when project empty",
  );
}

// 7) Requesting «иначе» still evaluates branches (task outcome hard-codes else)
{
  function emptyCondition(fieldId: string): AutomationConditions {
    return {
      version: 1,
      match: "all",
      rules: [
        {
          kind: "rule",
          id: createAutomationConditionId(),
          fieldId,
          operator: "empty",
        },
      ],
    };
  }

  const gate = transition({
    fromOptionId: "reviewer",
    branches: [
      createAutomationStageTransitionBranch(
        "accepted",
        emptyCondition("acceptor"),
      ),
    ],
    elseOptionId: "acceptor_review",
  });

  const emptyToElse = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "reviewer",
    toOptionId: "acceptor_review",
    values: { acceptor: "" },
  });
  assert(
    emptyToElse.kind === "redirect" && emptyToElse.optionId === "accepted",
    "empty + move to else → redirect to Если",
  );

  const emptyToThen = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "reviewer",
    toOptionId: "accepted",
    values: { acceptor: "" },
  });
  assert(
    emptyToThen.kind === "allow" && emptyToThen.optionId === "accepted",
    "empty + move to Если → allow",
  );

  const filledToElse = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "reviewer",
    toOptionId: "acceptor_review",
    values: { acceptor: "user-1" },
  });
  assert(
    filledToElse.kind === "allow" &&
      filledToElse.optionId === "acceptor_review",
    "filled + move to else → allow else",
  );

  const filledToThen = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "reviewer",
    toOptionId: "accepted",
    values: { acceptor: "user-1" },
  });
  assert(
    filledToThen.kind === "redirect" &&
      filledToThen.optionId === "acceptor_review",
    "filled + move to Если → redirect to else",
  );

  const freeMove = resolveStageTransition({
    transitions: [gate],
    fromOptionId: "reviewer",
    toOptionId: "rework",
    values: { acceptor: "" },
  });
  assert(
    freeMove.kind === "allow" && freeMove.optionId === "rework",
    "move outside gateway stays free",
  );
}

console.log("resolve-stage-transition.test.ts: ok");
