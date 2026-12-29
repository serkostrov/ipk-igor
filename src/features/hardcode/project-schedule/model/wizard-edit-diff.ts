import type { WorkItemDependencyType } from "../../project-gantt/model/contracts";

export type ScheduleWizardEditLink = {
  predecessorTempId: string;
  successorTempId: string;
  dependencyType: WorkItemDependencyType;
  lagBusinessDays: number;
};

export type ScheduleWizardEditSnapshot = {
  stageIds: string[];
  departmentCodes: string[];
  selectedIds: string[];
  taskStages: Record<string, string>;
  durations: Record<string, number>;
  links: ScheduleWizardEditLink[];
  startDate: string;
};

export type ScheduleWizardTaskChange =
  "added" | "removed" | "moved" | "reordered";
export type ScheduleWizardLinkChange = "added" | "changed";
export type ScheduleWizardItemChange = "added" | "removed";

export type ScheduleWizardEditDiff = {
  stagesAdded: string[];
  stagesRemoved: string[];
  departmentsAdded: string[];
  departmentsRemoved: string[];
  tasksAdded: string[];
  tasksRemoved: string[];
  tasksMoved: string[];
  tasksReordered: boolean;
  tasksReorderedIds: string[];
  durationsChanged: string[];
  linksAdded: string[];
  linksRemoved: string[];
  linksChanged: string[];
  startDateChanged: boolean;
};

export function scheduleWizardLinkKey(link: {
  predecessorTempId: string;
  successorTempId: string;
}): string {
  return `${link.predecessorTempId}→${link.successorTempId}`;
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function addedIds(
  current: readonly string[],
  baseline: readonly string[],
): string[] {
  const before = new Set(baseline);
  return unique(current).filter((id) => !before.has(id));
}

function removedIds(
  current: readonly string[],
  baseline: readonly string[],
): string[] {
  const now = new Set(current);
  return unique(baseline).filter((id) => !now.has(id));
}

function linkSignature(link: ScheduleWizardEditLink): string {
  return `${link.dependencyType}:${link.lagBusinessDays}`;
}

export function diffScheduleWizardEdit(
  baseline: ScheduleWizardEditSnapshot,
  current: ScheduleWizardEditSnapshot,
): ScheduleWizardEditDiff {
  const tasksAdded = addedIds(current.selectedIds, baseline.selectedIds);
  const tasksRemoved = removedIds(current.selectedIds, baseline.selectedIds);
  const kept = current.selectedIds.filter((id) =>
    baseline.selectedIds.includes(id),
  );
  const baselineKept = baseline.selectedIds.filter((id) =>
    current.selectedIds.includes(id),
  );
  const tasksMoved = kept.filter(
    (id) => (current.taskStages[id] ?? "") !== (baseline.taskStages[id] ?? ""),
  );
  const stayedInPlace = kept.filter((id) => !tasksMoved.includes(id));
  const baselineStayed = baselineKept.filter((id) => !tasksMoved.includes(id));
  const tasksReorderedIds = stayedInPlace.filter(
    (id, index) => baselineStayed[index] !== id,
  );
  const durationsChanged = current.selectedIds.filter((id) => {
    const next = current.durations[id];
    const prev = baseline.durations[id];
    return next != null && prev != null && next !== prev;
  });

  const baselineLinks = new Map(
    baseline.links.map((link) => [scheduleWizardLinkKey(link), link] as const),
  );
  const currentLinks = new Map(
    current.links.map((link) => [scheduleWizardLinkKey(link), link] as const),
  );
  const linksAdded: string[] = [];
  const linksChanged: string[] = [];
  for (const [key, link] of currentLinks) {
    const previous = baselineLinks.get(key);
    if (!previous) {
      linksAdded.push(key);
      continue;
    }
    if (linkSignature(link) !== linkSignature(previous)) {
      linksChanged.push(key);
    }
  }
  const linksRemoved = [...baselineLinks.keys()].filter(
    (key) => !currentLinks.has(key),
  );

  return {
    stagesAdded: addedIds(current.stageIds, baseline.stageIds),
    stagesRemoved: removedIds(current.stageIds, baseline.stageIds),
    departmentsAdded: addedIds(
      current.departmentCodes,
      baseline.departmentCodes,
    ),
    departmentsRemoved: removedIds(
      current.departmentCodes,
      baseline.departmentCodes,
    ),
    tasksAdded,
    tasksRemoved,
    tasksMoved,
    tasksReordered: tasksReorderedIds.length > 0,
    tasksReorderedIds,
    durationsChanged,
    linksAdded,
    linksRemoved,
    linksChanged,
    startDateChanged: current.startDate !== baseline.startDate,
  };
}

export function scheduleWizardEditHasChanges(
  diff: ScheduleWizardEditDiff,
): boolean {
  return (
    diff.stagesAdded.length +
      diff.stagesRemoved.length +
      diff.departmentsAdded.length +
      diff.departmentsRemoved.length +
      diff.tasksAdded.length +
      diff.tasksRemoved.length +
      diff.tasksMoved.length +
      diff.durationsChanged.length +
      diff.linksAdded.length +
      diff.linksRemoved.length +
      diff.linksChanged.length >
      0 ||
    diff.tasksReordered ||
    diff.startDateChanged
  );
}

export function scheduleWizardStepHasChanges(
  diff: ScheduleWizardEditDiff,
  step: 1 | 2 | 3 | 4 | 5,
): boolean {
  if (step === 1) {
    return diff.stagesAdded.length + diff.stagesRemoved.length > 0;
  }
  if (step === 2) {
    return diff.departmentsAdded.length + diff.departmentsRemoved.length > 0;
  }
  if (step === 3) {
    return (
      diff.tasksAdded.length +
        diff.tasksRemoved.length +
        diff.tasksMoved.length >
        0 || diff.tasksReordered
    );
  }
  if (step === 4) {
    return diff.durationsChanged.length > 0 || diff.tasksReordered;
  }
  return (
    diff.linksAdded.length +
      diff.linksRemoved.length +
      diff.linksChanged.length >
      0 || diff.startDateChanged
  );
}

export function scheduleWizardStageChange(
  diff: ScheduleWizardEditDiff,
  stageId: string,
): ScheduleWizardItemChange | null {
  if (diff.stagesAdded.includes(stageId)) return "added";
  if (diff.stagesRemoved.includes(stageId)) return "removed";
  return null;
}

export function scheduleWizardDepartmentChange(
  diff: ScheduleWizardEditDiff,
  code: string,
): ScheduleWizardItemChange | null {
  if (diff.departmentsAdded.includes(code)) return "added";
  if (diff.departmentsRemoved.includes(code)) return "removed";
  return null;
}

export function scheduleWizardTaskChange(
  diff: ScheduleWizardEditDiff,
  tempId: string,
): ScheduleWizardTaskChange | null {
  if (diff.tasksAdded.includes(tempId)) return "added";
  if (diff.tasksRemoved.includes(tempId)) return "removed";
  if (diff.tasksMoved.includes(tempId)) return "moved";
  if (diff.tasksReorderedIds.includes(tempId)) return "reordered";
  return null;
}

export function scheduleWizardLinkChange(
  diff: ScheduleWizardEditDiff,
  link: { predecessorTempId: string; successorTempId: string },
): ScheduleWizardLinkChange | null {
  const key = scheduleWizardLinkKey(link);
  if (diff.linksAdded.includes(key)) return "added";
  if (diff.linksChanged.includes(key)) return "changed";
  return null;
}
