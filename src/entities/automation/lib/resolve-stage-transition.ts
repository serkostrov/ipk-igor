import type { Entity } from "@/entities/entity";
import { matchAutomationConditions } from "./evaluate-conditions";
import {
  getStageTransitionPrimaryToOptionId,
  stageTransitionBranchTargets,
  type AutomationStageTransition,
} from "../model/types";

export type StageTransitionResolution =
  | { kind: "allow"; optionId: string }
  | {
      kind: "redirect";
      optionId: string;
      transition: AutomationStageTransition;
    }
  | {
      kind: "block";
      transition?: AutomationStageTransition;
      message: string;
    };

/**
 * Resolve a requested stage move against configured edge gateways.
 * No matching transition → allow as requested.
 * Branches are evaluated top-down; first match wins, then «иначе».
 * Pass `entityId` + `entities` so lookup conditions match the UI.
 *
 * Gateways apply when leaving `from` toward *any* configured destination
 * (Если / Иначе-если / Иначе). Requesting the «иначе» stage still evaluates
 * conditions — otherwise empty-field branches never win when a task outcome
 * hard-codes the next sequential stage.
 */
export function resolveStageTransition(input: {
  transitions: AutomationStageTransition[];
  fromOptionId: string;
  toOptionId: string;
  values: Record<string, string | undefined>;
  previousValues?: Record<string, string | undefined>;
  entityId?: string | null;
  entities?: Entity[];
}): StageTransitionResolution {
  const from = input.fromOptionId.trim();
  const to = input.toOptionId.trim();
  if (!from || !to || from === to) {
    return { kind: "allow", optionId: to };
  }

  const transition = findStageGatewayForMove(input.transitions, from, to);
  if (!transition) {
    // Destination is outside this stage's gateway — free manual / return moves.
    return { kind: "allow", optionId: to };
  }

  const primary = transition.branches[0];
  if (!primary) {
    return { kind: "allow", optionId: to };
  }

  // Single unconditional branch → placeholder edge; don't block / redirect.
  if (
    transition.branches.length === 1 &&
    primary.conditions.rules.length === 0
  ) {
    return { kind: "allow", optionId: to };
  }

  const conditionCtx = {
    values: input.values,
    previousValues: input.previousValues,
    entityId: input.entityId,
    entities: input.entities,
  };

  for (const branch of transition.branches) {
    const target = branch.toOptionId.trim();
    if (!target || target === from) continue;
    if (!matchAutomationConditions(branch.conditions, conditionCtx)) continue;
    if (target === to) {
      return { kind: "allow", optionId: to };
    }
    return { kind: "redirect", optionId: target, transition };
  }

  const elseId = transition.elseOptionId.trim();
  if (elseId && elseId !== from) {
    if (elseId === to) {
      return { kind: "allow", optionId: to };
    }
    return { kind: "redirect", optionId: elseId, transition };
  }

  return {
    kind: "block",
    transition,
    message: "Условия перехода на эту стадию не выполнены",
  };
}

/**
 * Resolve the destination stage when leaving `fromOptionId`.
 * Prefers the configured gateway edge (branches / else); otherwise `fallbackTo`.
 */
export function resolveStageLeaveDestination(input: {
  transitions: AutomationStageTransition[];
  fromOptionId: string;
  fallbackToOptionId?: string;
  values: Record<string, string | undefined>;
  previousValues?: Record<string, string | undefined>;
  entityId?: string | null;
  entities?: Entity[];
}): StageTransitionResolution {
  const from = input.fromOptionId.trim();
  if (!from) {
    const fallback = input.fallbackToOptionId?.trim() ?? "";
    return { kind: "allow", optionId: fallback };
  }

  const edge =
    input.transitions.find((item) => item.fromOptionId.trim() === from) ?? null;
  if (!edge) {
    const fallback = input.fallbackToOptionId?.trim() ?? "";
    return { kind: "allow", optionId: fallback };
  }

  const primary = getStageTransitionPrimaryToOptionId(edge);
  if (!primary) {
    const fallback = input.fallbackToOptionId?.trim() ?? "";
    return { kind: "allow", optionId: fallback };
  }

  return resolveStageTransition({
    transitions: input.transitions,
    fromOptionId: from,
    toOptionId: primary,
    values: input.values,
    previousValues: input.previousValues,
    entityId: input.entityId,
    entities: input.entities,
  });
}

/**
 * Builder / canvas helper: edge keyed by from → primary «Тогда».
 * Do not use for runtime routing — prefer `findStageGatewayForMove`.
 */
export function findStageTransition(
  transitions: AutomationStageTransition[],
  fromOptionId: string,
  toOptionId: string,
) {
  const from = fromOptionId.trim();
  const to = toOptionId.trim();
  return (
    transitions.find(
      (item) =>
        item.fromOptionId === from &&
        getStageTransitionPrimaryToOptionId(item) === to,
    ) ?? null
  );
}

/**
 * Runtime gateway lookup: from → any branch / else destination.
 * Falls back to the classic from→primary edge so requesting «Тогда» still gates
 * even when primary equals a previous else id on another edge.
 */
export function findStageGatewayForMove(
  transitions: AutomationStageTransition[],
  fromOptionId: string,
  toOptionId: string,
) {
  const from = fromOptionId.trim();
  const to = toOptionId.trim();
  if (!from || !to) return null;

  const byDestination =
    transitions.find((item) => {
      if (item.fromOptionId.trim() !== from) return false;
      return stageTransitionBranchTargets(item).includes(to);
    }) ?? null;
  if (byDestination) return byDestination;

  return findStageTransition(transitions, from, to);
}

export function stageTransitionIsConfigured(
  transition: AutomationStageTransition | null | undefined,
) {
  // Any saved transition is active — including unconditional («без условий»).
  return Boolean(transition);
}
