/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/wizard-edit-diff.test.ts
 */
import {
  diffScheduleWizardEdit,
  scheduleWizardEditHasChanges,
  scheduleWizardStepHasChanges,
  scheduleWizardTaskChange,
  type ScheduleWizardEditSnapshot,
} from "./wizard-edit-diff";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const baseline: ScheduleWizardEditSnapshot = {
  stageIds: ["s1"],
  departmentCodes: ["GIP", "AR"],
  selectedIds: ["t1", "t2"],
  taskStages: { t1: "s1", t2: "s1" },
  durations: { t1: 3, t2: 5 },
  links: [
    {
      predecessorTempId: "t1",
      successorTempId: "t2",
      dependencyType: "finish_to_start",
      lagBusinessDays: 0,
    },
  ],
  startDate: "2026-02-16",
};

const unchanged = diffScheduleWizardEdit(baseline, baseline);
assert(
  !scheduleWizardEditHasChanges(unchanged),
  "same snapshot has no changes",
);

const edited = diffScheduleWizardEdit(baseline, {
  ...baseline,
  stageIds: ["s1", "s2"],
  departmentCodes: ["GIP"],
  selectedIds: ["t1", "t3"],
  taskStages: { t1: "s2", t3: "s1" },
  durations: { t1: 4, t3: 2 },
  links: [
    {
      predecessorTempId: "t1",
      successorTempId: "t3",
      dependencyType: "start_to_start",
      lagBusinessDays: 1,
    },
  ],
  startDate: "2026-03-01",
});

assert(edited.stagesAdded.join() === "s2", "detects added stage");
assert(edited.departmentsRemoved.join() === "AR", "detects removed department");
assert(edited.tasksAdded.join() === "t3", "detects added task");
assert(edited.tasksRemoved.join() === "t2", "detects removed task");
assert(edited.tasksMoved.join() === "t1", "detects moved task");
assert(edited.durationsChanged.join() === "t1", "detects duration change");
assert(edited.linksRemoved.includes("t1→t2"), "detects removed link");
assert(edited.linksAdded.includes("t1→t3"), "detects added link");
assert(edited.startDateChanged, "detects start date change");
assert(scheduleWizardStepHasChanges(edited, 1), "step 1 tracks stages");
assert(scheduleWizardStepHasChanges(edited, 4), "step 4 tracks durations");
assert(scheduleWizardEditHasChanges(edited), "edited snapshot has changes");

const reordered = diffScheduleWizardEdit(baseline, {
  ...baseline,
  selectedIds: ["t2", "t1"],
});
assert(reordered.tasksReordered, "detects task reorder");
assert(
  reordered.tasksReorderedIds.join() === "t2,t1",
  "marks both tasks that changed places",
);
assert(
  scheduleWizardTaskChange(reordered, "t1") === "reordered",
  "reordered task is marked",
);
assert(
  scheduleWizardStepHasChanges(reordered, 4),
  "duration step also tracks reorder",
);

const movedOnly = diffScheduleWizardEdit(baseline, {
  ...baseline,
  selectedIds: ["t1", "t2"],
  taskStages: { t1: "s2", t2: "s1" },
});
assert(movedOnly.tasksMoved.join() === "t1", "move is not treated as reorder");
assert(!movedOnly.tasksReordered, "moved task does not mark remaining order");

console.log("wizard-edit-diff.test.ts ok");
