import {
  addBusinessDays,
  businessDaysBetween,
} from "@/shared/lib/business-days";

export type CpmDependencyType =
  "finish_to_start" | "start_to_start" | "finish_to_finish" | "start_to_finish";

export type CpmTask = {
  id: string;
  durationBusinessDays: number;
};

export type CpmEdge = {
  predecessorId: string;
  successorId: string;
  dependencyType?: CpmDependencyType;
  lagBusinessDays?: number;
};

export type CpmResult = {
  earlyStart: Record<string, string>;
  earlyFinish: Record<string, string>;
  lateStart: Record<string, string>;
  lateFinish: Record<string, string>;
  totalFloat: Record<string, number>;
  criticalIds: string[];
  projectEnd: string;
};

function dependencyTypeOf(edge: CpmEdge): CpmDependencyType {
  return edge.dependencyType ?? "finish_to_start";
}

/** Earliest successor start allowed by one predecessor link. */
export function successorStartBound(
  dependencyType: CpmDependencyType,
  predecessorStart: string,
  predecessorFinish: string,
  successorDurationBusinessDays: number,
  lagBusinessDays = 0,
): string {
  const duration = Math.max(1, successorDurationBusinessDays);
  const lag = lagBusinessDays;
  if (dependencyType === "start_to_start") {
    return addBusinessDays(predecessorStart, lag);
  }
  if (dependencyType === "start_to_finish") {
    return addBusinessDays(predecessorStart, lag - (duration - 1));
  }
  if (dependencyType === "finish_to_finish") {
    return addBusinessDays(predecessorFinish, lag - (duration - 1));
  }
  return addBusinessDays(predecessorFinish, 1 + lag);
}

/** Latest predecessor finish allowed by one successor link. */
export function predecessorLateFinishBound(
  dependencyType: CpmDependencyType,
  successorLateStart: string,
  successorLateFinish: string,
  predecessorDurationBusinessDays: number,
  lagBusinessDays = 0,
): string {
  const duration = Math.max(1, predecessorDurationBusinessDays);
  const lag = lagBusinessDays;
  if (dependencyType === "start_to_start") {
    return addBusinessDays(
      addBusinessDays(successorLateStart, -lag),
      duration - 1,
    );
  }
  if (dependencyType === "start_to_finish") {
    return addBusinessDays(
      addBusinessDays(successorLateFinish, -lag),
      duration - 1,
    );
  }
  if (dependencyType === "finish_to_finish") {
    return addBusinessDays(successorLateFinish, -lag);
  }
  return addBusinessDays(successorLateStart, -(1 + lag));
}

/**
 * CPM on business days for FS, SS, FF and SF links
 * (mirror of project_schedule_recalc_cpm).
 */
export function calculateScheduleCpm(input: {
  tasks: readonly CpmTask[];
  edges: readonly CpmEdge[];
  projectStart: string;
}): CpmResult {
  const { tasks, edges, projectStart } = input;
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const incoming = new Map<string, CpmEdge[]>();
  const outgoing = new Map<string, CpmEdge[]>();
  for (const edge of edges) {
    if (!byId.has(edge.predecessorId) || !byId.has(edge.successorId)) continue;
    const ins = incoming.get(edge.successorId) ?? [];
    ins.push(edge);
    incoming.set(edge.successorId, ins);
    const outs = outgoing.get(edge.predecessorId) ?? [];
    outs.push(edge);
    outgoing.set(edge.predecessorId, outs);
  }

  const earlyStart: Record<string, string> = {};
  const earlyFinish: Record<string, string> = {};

  const order = topological(
    tasks.map((t) => t.id),
    edges,
  );
  for (const id of order) {
    const task = byId.get(id)!;
    const dur = Math.max(1, task.durationBusinessDays);
    const bounds: string[] = [];
    for (const edge of incoming.get(id) ?? []) {
      const predEs = earlyStart[edge.predecessorId];
      const predEf = earlyFinish[edge.predecessorId];
      if (!predEs || !predEf) continue;
      bounds.push(
        successorStartBound(
          dependencyTypeOf(edge),
          predEs,
          predEf,
          dur,
          edge.lagBusinessDays ?? 0,
        ),
      );
    }
    const es = bounds.length > 0 ? bounds.sort().at(-1)! : projectStart;
    earlyStart[id] = es;
    earlyFinish[id] = addBusinessDays(es, dur - 1);
  }

  const projectEnd = Object.values(earlyFinish).sort().at(-1) ?? projectStart;
  const lateStart: Record<string, string> = {};
  const lateFinish: Record<string, string> = {};

  for (const id of [...order].reverse()) {
    const task = byId.get(id)!;
    const dur = Math.max(1, task.durationBusinessDays);
    let lf = projectEnd;
    for (const edge of outgoing.get(id) ?? []) {
      const succLs = lateStart[edge.successorId];
      const succLf = lateFinish[edge.successorId];
      if (!succLs || !succLf) continue;
      const bound = predecessorLateFinishBound(
        dependencyTypeOf(edge),
        succLs,
        succLf,
        dur,
        edge.lagBusinessDays ?? 0,
      );
      if (bound < lf) lf = bound;
    }
    lateFinish[id] = lf;
    lateStart[id] = addBusinessDays(lf, -(dur - 1));
  }

  const totalFloat: Record<string, number> = {};
  const criticalIds: string[] = [];
  for (const task of tasks) {
    const es = earlyStart[task.id]!;
    const ef = earlyFinish[task.id]!;
    const ls = lateStart[task.id]!;
    const lf = lateFinish[task.id]!;
    const floatDays = Math.max((businessDaysBetween(ef, lf) ?? 1) - 1, 0);
    totalFloat[task.id] = floatDays;
    if (es === ls && ef === lf) criticalIds.push(task.id);
  }

  return {
    earlyStart,
    earlyFinish,
    lateStart,
    lateFinish,
    totalFloat,
    criticalIds,
    projectEnd,
  };
}

function topological(
  ids: readonly string[],
  edges: readonly CpmEdge[],
): string[] {
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!indeg.has(edge.predecessorId) || !indeg.has(edge.successorId)) {
      continue;
    }
    indeg.set(edge.successorId, (indeg.get(edge.successorId) ?? 0) + 1);
    const list = outgoing.get(edge.predecessorId) ?? [];
    list.push(edge.successorId);
    outgoing.set(edge.predecessorId, list);
  }
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0).sort();
  const result: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    result.push(id);
    for (const succ of (outgoing.get(id) ?? []).slice().sort()) {
      const next = (indeg.get(succ) ?? 0) - 1;
      indeg.set(succ, next);
      if (next === 0) queue.push(succ);
      queue.sort();
    }
  }
  if (result.length !== ids.length) {
    // Cycle fallback: append remaining in id order
    for (const id of ids) {
      if (!result.includes(id)) result.push(id);
    }
  }
  return result;
}
