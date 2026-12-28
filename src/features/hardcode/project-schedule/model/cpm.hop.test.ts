/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/cpm.hop.test.ts
 */
import { calculateScheduleCpm } from "./cpm";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// A(2) -> B(2) -> C(2); D(2) parallel with B
const result = calculateScheduleCpm({
  projectStart: "2026-01-05", // Monday
  tasks: [
    { id: "A", durationBusinessDays: 2 },
    { id: "B", durationBusinessDays: 2 },
    { id: "C", durationBusinessDays: 2 },
    { id: "D", durationBusinessDays: 2 },
  ],
  edges: [
    { predecessorId: "A", successorId: "B" },
    { predecessorId: "B", successorId: "C" },
    { predecessorId: "A", successorId: "D" },
  ],
});

assert(result.criticalIds.includes("A"), "A on CP");
assert(result.criticalIds.includes("B"), "B on CP");
assert(result.criticalIds.includes("C"), "C on CP");
assert(result.totalFloat.D! > 0 || result.criticalIds.includes("D"), "D float");

const longerCritical = calculateScheduleCpm({
  projectStart: "2026-01-05",
  tasks: [
    { id: "A", durationBusinessDays: 5 },
    { id: "B", durationBusinessDays: 2 },
    { id: "C", durationBusinessDays: 2 },
  ],
  edges: [
    { predecessorId: "A", successorId: "B" },
    { predecessorId: "B", successorId: "C" },
  ],
});

assert(
  longerCritical.projectEnd > result.projectEnd,
  "longer A shifts project end",
);

const startToStart = calculateScheduleCpm({
  projectStart: "2026-01-05",
  tasks: [
    { id: "A", durationBusinessDays: 3 },
    { id: "B", durationBusinessDays: 2 },
  ],
  edges: [
    {
      predecessorId: "A",
      successorId: "B",
      dependencyType: "start_to_start",
    },
  ],
});
assert(
  startToStart.earlyStart.B === "2026-01-05",
  "SS starts with predecessor",
);
assert(
  startToStart.earlyFinish.B === "2026-01-06",
  "SS keeps successor duration",
);

const finishToFinish = calculateScheduleCpm({
  projectStart: "2026-01-05",
  tasks: [
    { id: "A", durationBusinessDays: 3 },
    { id: "B", durationBusinessDays: 2 },
  ],
  edges: [
    {
      predecessorId: "A",
      successorId: "B",
      dependencyType: "finish_to_finish",
    },
  ],
});
assert(
  finishToFinish.earlyFinish.B === finishToFinish.earlyFinish.A,
  "FF finishes with predecessor",
);
assert(
  finishToFinish.earlyStart.B === "2026-01-06",
  "FF shifts successor start",
);

const startToFinish = calculateScheduleCpm({
  projectStart: "2026-01-05",
  tasks: [
    { id: "A", durationBusinessDays: 3 },
    { id: "B", durationBusinessDays: 1 },
  ],
  edges: [
    {
      predecessorId: "A",
      successorId: "B",
      dependencyType: "start_to_finish",
    },
  ],
});
assert(
  startToFinish.earlyFinish.B === startToFinish.earlyStart.A,
  "SF finishes when predecessor starts",
);

console.log(
  `cpm.hop.test.ts OK (end=${result.projectEnd}, critical=${result.criticalIds.join(",")})`,
);
