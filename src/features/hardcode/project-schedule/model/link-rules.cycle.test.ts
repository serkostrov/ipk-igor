/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/link-rules.cycle.test.ts
 */
import {
  generateScheduleLinks,
  keepAcyclicScheduleLinks,
  scheduleLinkWouldCycle,
} from "./link-rules";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const links = generateScheduleLinks(
  [
    {
      id: "pd",
      name: "Разработка ПД",
      departmentId: "ТХО",
      taskType: "documentation",
      documentType: "ПД",
      rowOrder: 1,
    },
    {
      id: "remarks",
      name: "Отработка замечаний/согласование документации",
      departmentId: "ТХО",
      taskType: "remarks",
      documentType: "Прочее",
      rowOrder: 2,
    },
  ],
  { followRowOrder: true },
);

assert(
  links.some(
    (link) => link.predecessorId === "pd" && link.successorId === "remarks",
  ),
  "row order should link PD to remarks",
);
assert(
  links.some(
    (link) => link.predecessorId === "remarks" && link.successorId === "pd",
  ),
  "rule 2 should link remarks back to PD",
);

const acyclic = keepAcyclicScheduleLinks(links);
assert(
  acyclic.some(
    (link) => link.predecessorId === "pd" && link.successorId === "remarks",
  ),
  "earlier row-order link should stay",
);
assert(
  !acyclic.some(
    (link) => link.predecessorId === "remarks" && link.successorId === "pd",
  ),
  "cyclic reverse link should be dropped",
);
assert(
  scheduleLinkWouldCycle(
    [{ predecessorId: "pd", successorId: "remarks" }],
    "remarks",
    "pd",
  ),
  "reverse edge should be reported as a cycle",
);

console.log("link-rules.cycle.test.ts OK");
