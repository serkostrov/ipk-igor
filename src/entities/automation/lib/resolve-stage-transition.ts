import type { Entity } from "@/entities/entity";
import { matchAutomationConditions } from "./evaluate-conditions";
import {
  getStageTransitionPrimaryToOptionId,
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

  const transition = findStageTransition(input.transitions, from, to);
  if (!transition) {
    // No edge for this pair — allow free manual moves. Conditioned gates
    // apply only to the exact from→primary-then edges that were configured.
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

export function stageTransitionIsConfigured(
  transition: AutomationStageTransition | null | undefined,
) {
  // Any saved transition is active — including unconditional («без условий»).
  return Boolean(transition);
}
