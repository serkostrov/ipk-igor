import type {
  ScheduleStageTemplate,
  ScheduleStageTemplateStep,
} from "./catalog";

export type StageTemplateTask = {
  id: string;
  name: string;
  departmentId: string | null;
  taskType: string | null;
  documentType: string | null;
  rowOrder: number;
};

function normalizeText(value: string): string {
  return value.toLocaleLowerCase("ru").replace(/\s+/g, " ").trim();
}

export function taskMatchesTemplateStep(
  task: Pick<StageTemplateTask, "name" | "taskType" | "documentType">,
  step: ScheduleStageTemplateStep,
): boolean {
  const documentTypes = step.documentTypes;
  const taskTypes = step.taskTypes;
  const patterns = step.namePatterns;
  const typeSpecified = documentTypes.length > 0 || taskTypes.length > 0;
  const typeMatch =
    typeSpecified &&
    (documentTypes.length === 0 ||
      documentTypes.includes(task.documentType ?? "")) &&
    (taskTypes.length === 0 || taskTypes.includes(task.taskType ?? ""));
  const name = normalizeText(task.name);
  const nameMatch = patterns.some((pattern) =>
    name.includes(normalizeText(pattern)),
  );
  return typeMatch || nameMatch;
}

type Claim = {
  templateCode: string;
  stepIndex: number;
};

/**
 * Reorder department tasks: matched template tasks move among their file slots
 * according to template step order; unmatched tasks keep their place.
 */
export function orderDepartmentTasksByTemplates<T extends StageTemplateTask>(
  tasks: readonly T[],
  templates: readonly ScheduleStageTemplate[],
): T[] {
  const ordered = [...tasks].sort(
    (a, b) => a.rowOrder - b.rowOrder || a.id.localeCompare(b.id),
  );
  const documentTemplates = templates.filter(
    (item) => item.kind === "document",
  );
  if (documentTemplates.length === 0 || ordered.length === 0) return ordered;

  const claims = new Map<string, Claim>();
  for (const template of documentTemplates) {
    template.steps.forEach((step, stepIndex) => {
      for (const task of ordered) {
        if (claims.has(task.id)) continue;
        if (!taskMatchesTemplateStep(task, step)) continue;
        claims.set(task.id, { templateCode: template.code, stepIndex });
      }
    });
  }

  const queues = new Map<string, T[]>();
  for (const template of documentTemplates) {
    const claimed = ordered
      .filter((task) => claims.get(task.id)?.templateCode === template.code)
      .sort((a, b) => {
        const stepA = claims.get(a.id)?.stepIndex ?? 0;
        const stepB = claims.get(b.id)?.stepIndex ?? 0;
        return (
          stepA - stepB || a.rowOrder - b.rowOrder || a.id.localeCompare(b.id)
        );
      });
    queues.set(template.code, claimed);
  }

  const cursors = new Map<string, number>();
  return ordered.map((task) => {
    const claim = claims.get(task.id);
    if (!claim) return task;
    const queue = queues.get(claim.templateCode) ?? [];
    const index = cursors.get(claim.templateCode) ?? 0;
    cursors.set(claim.templateCode, index + 1);
    return queue[index] ?? task;
  });
}

export function orderTasksByDepartmentTemplates<T extends StageTemplateTask>(
  tasks: readonly T[],
  templates: readonly ScheduleStageTemplate[],
): T[] {
  const byDept = new Map<string, T[]>();
  const noDept: T[] = [];
  for (const task of tasks) {
    if (!task.departmentId) {
      noDept.push(task);
      continue;
    }
    const list = byDept.get(task.departmentId) ?? [];
    list.push(task);
    byDept.set(task.departmentId, list);
  }
  const result: T[] = [...noDept];
  for (const dept of [...byDept.keys()].sort((a, b) =>
    a.localeCompare(b, "ru"),
  )) {
    result.push(
      ...orderDepartmentTasksByTemplates(byDept.get(dept) ?? [], templates),
    );
  }
  return result;
}
