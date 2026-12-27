/**
 * No-volume issues match the department calculation GIP is asked to approve.
 * Run: npx --yes vite-node src/features/hardcode/tkp-volumes/model/no-volume.test.ts
 */
import {
  departmentReportedNoVolume,
  noVolumeIssueAwaitsGipDecision,
  noVolumeIssueMatchesDepartment,
  noVolumeIssueWithoutDepartment,
} from "./no-volume";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  noVolumeIssueMatchesDepartment({ departmentLabel: "ОСК" }, "ОСК"),
  "exact department matches",
);
assert(
  noVolumeIssueMatchesDepartment({ departmentLabel: "ОСК, ЭиА" }, "эиа"),
  "joined department list matches one department",
);
assert(
  !noVolumeIssueMatchesDepartment({ departmentLabel: "ОСК" }, "ЭТО"),
  "another department does not match",
);
assert(
  departmentReportedNoVolume(
    [
      {
        id: "1",
        taskId: "t",
        taskName: "Заполнить",
        assigneeUserId: null,
        assigneeName: "Иванов",
        departmentLabel: "ОСК",
        stageLabel: "",
        outcomeLabel: "Нет объёмов",
        createdAt: "2026-12-25T00:00:00.000Z",
      },
    ],
    "ОСК",
  ),
  "open issue marks the department calculation",
);

const openIssue = {
  id: "1",
  taskId: "t",
  taskName: "Заполнить",
  assigneeUserId: null,
  assigneeName: "Иванов",
  departmentLabel: "ОСК",
  stageLabel: "",
  outcomeLabel: "Нет объёмов",
  createdAt: "2026-12-25T00:00:00.000Z",
};

assert(
  noVolumeIssueAwaitsGipDecision(openIssue, [
    { departmentLabel: "ОСК", approved: false },
  ]),
  "awaiting calculation still needs the GIP decision plaque",
);
assert(
  !noVolumeIssueAwaitsGipDecision(openIssue, [
    { departmentLabel: "ОСК", approved: true },
  ]),
  "approved no-volume calculation hides the GIP decision plaque",
);
assert(
  noVolumeIssueWithoutDepartment(openIssue, "ОСК") == null,
  "returning the only department drops the issue",
);
