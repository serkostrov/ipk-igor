/**
 * Pure TS mirror of SQL auto-link rules 1–10 (ТЗ §6.3).
 * Used for unit tests and client-side preview; SQL remains source of truth at commit.
 */

export type LinkRuleTask = {
  id: string;
  name: string;
  departmentId: string | null;
  taskType: string | null;
  documentType: string | null;
  rowOrder: number;
};

export type GeneratedLink = {
  predecessorId: string;
  successorId: string;
  ruleCode: string;
  lagBusinessDays: number;
};

function byDeptOrder(tasks: readonly LinkRuleTask[]): LinkRuleTask[] {
  return [...tasks].sort(
    (a, b) =>
      (a.departmentId ?? "").localeCompare(b.departmentId ?? "", "ru") ||
      a.rowOrder - b.rowOrder ||
      a.id.localeCompare(b.id),
  );
}

function parseAssignmentTarget(name: string): string | null {
  if (/МРО/i.test(name)) return "МРО";
  if (/ОАиС/i.test(name)) return "ОАиС";
  if (/ЭТО/i.test(name)) return "ЭТО";
  if (/ООВиК/i.test(name)) return "ООВиК";
  if (/ОВК|ОВиК/i.test(name)) return "ОВК";
  if (/АСО/i.test(name)) return "АСО";
  if (/СМО/i.test(name)) return "СМО";
  if (/(^|[^А-Яа-яA-Za-z])ГП([^А-Яа-яA-Za-z]|$)/i.test(name)) return "ГП";
  return null;
}

export function generateScheduleLinks(
  tasks: readonly LinkRuleTask[],
  options?: { rdToPdLagBusinessDays?: number },
): GeneratedLink[] {
  const lag = options?.rdToPdLagBusinessDays ?? 0;
  const links: GeneratedLink[] = [];
  const add = (
    pred: string | undefined | null,
    succ: string | undefined | null,
    ruleCode: string,
    lagDays = 0,
  ) => {
    if (!pred || !succ || pred === succ) return;
    if (
      links.some(
        (l) =>
          l.predecessorId === pred &&
          l.successorId === succ &&
          l.ruleCode === ruleCode,
      )
    ) {
      return;
    }
    links.push({
      predecessorId: pred,
      successorId: succ,
      ruleCode,
      lagBusinessDays: lagDays,
    });
  };

  // Rule 1: sequential within department
  let prev: LinkRuleTask | null = null;
  for (const task of byDeptOrder(tasks)) {
    if (!task.departmentId) continue;
    if (prev && prev.departmentId === task.departmentId) {
      add(prev.id, task.id, "rule_1");
    }
    prev = task;
  }

  // Rule 2: remarks → PD docs same department
  for (const remarks of tasks.filter((t) => t.taskType === "remarks")) {
    for (const pd of tasks.filter(
      (t) =>
        t.departmentId === remarks.departmentId &&
        t.documentType === "ПД" &&
        t.taskType === "documentation",
    )) {
      add(remarks.id, pd.id, "rule_2", lag);
    }
  }

  // Rule 3: assignment → target department start
  for (const assignment of tasks.filter((t) => t.taskType === "assignment")) {
    const target = parseAssignmentTarget(assignment.name);
    if (!target) continue;
    const start = byDeptOrder(
      tasks.filter(
        (t) =>
          t.departmentId === target &&
          (t.taskType === "organizational" ||
            t.taskType === "survey" ||
            t.taskType === "design_study" ||
            t.taskType === "documentation"),
      ),
    )[0];
    add(assignment.id, start?.id, "rule_3");
  }

  // Rule 4: customer approval gates → later assignments
  for (const dept of ["ТХО", "МРО"] as const) {
    const gate = byDeptOrder(
      tasks.filter(
        (t) => t.departmentId === dept && t.taskType === "customer_approval",
      ),
    )[0];
    if (!gate) continue;
    for (const assignment of tasks.filter(
      (t) =>
        t.departmentId === dept &&
        t.taskType === "assignment" &&
        t.rowOrder > gate.rowOrder,
    )) {
      add(gate.id, assignment.id, "rule_4");
    }
  }

  // Rule 5
  const asoCalc = tasks.find(
    (t) =>
      t.departmentId === "АСО" &&
      /расчет строительных конструкций/i.test(t.name),
  );
  if (asoCalc) {
    const mroAssign = tasks.find(
      (t) =>
        t.departmentId === "МРО" &&
        t.taskType === "assignment" &&
        /АСО/i.test(t.name),
    );
    const survey = tasks.find(
      (t) =>
        t.departmentId === "ГИП" &&
        /обследование строительных конструкций/i.test(t.name),
    );
    add(mroAssign?.id, asoCalc.id, "rule_5");
    add(survey?.id, asoCalc.id, "rule_5");
  }

  // Rule 6
  const rdGp = byDeptOrder(
    tasks.filter((t) => t.departmentId === "ГП" && t.documentType === "РД"),
  )[0];
  if (rdGp) {
    for (const assignment of tasks.filter(
      (t) =>
        t.taskType === "assignment" &&
        ["МРО", "АСО", "ЭТО", "ОАиС", "ОВК", "ООВиК"].includes(
          t.departmentId ?? "",
        ) &&
        /ГП/i.test(t.name),
    )) {
      add(assignment.id, rdGp.id, "rule_6");
    }
  }

  // Rule 7
  const gipDocs = tasks.filter(
    (t) =>
      t.departmentId === "ГИП" &&
      t.taskType === "documentation" &&
      (t.documentType === "РД" ||
        t.documentType === "ПД" ||
        t.documentType === "ПССР" ||
        /пз|спецраздел/i.test(t.name)),
  );
  const deptRemarks = tasks.filter(
    (t) => t.departmentId !== "ГИП" && t.taskType === "remarks",
  );
  for (const doc of gipDocs) {
    for (const remarks of deptRemarks) {
      add(remarks.id, doc.id, "rule_7");
    }
  }

  // Rule 8
  const gipRemarks = byDeptOrder(
    tasks.filter((t) => t.departmentId === "ГИП" && t.taskType === "remarks"),
  )[0];
  for (const expertise of tasks.filter((t) => t.taskType === "expertise")) {
    add(gipRemarks?.id, expertise.id, "rule_8");
  }

  // Rule 9
  for (const nc of tasks.filter((t) => t.departmentId === "ТО(НК)")) {
    for (const doc of tasks.filter((t) => t.taskType === "documentation")) {
      const name = nc.name.toLocaleLowerCase("ru");
      const match =
        (name.includes("рд") && doc.documentType === "РД") ||
        (name.includes("пд") && doc.documentType === "ПД") ||
        (name.includes("псср") && doc.documentType === "ПССР") ||
        (name.includes("отр") && doc.documentType === "ОТР") ||
        (name.includes("ии") && doc.documentType === "Изыскания");
      if (match) add(doc.id, nc.id, "rule_9");
    }
  }

  return links;
}

/** Acceptance §10.2 helpers. */
export function findUnlinkedNonStartTasks(
  tasks: readonly LinkRuleTask[],
  links: readonly GeneratedLink[],
): LinkRuleTask[] {
  const hasPred = new Set(links.map((l) => l.successorId));
  return tasks.filter((task) => {
    if (hasPred.has(task.id)) return false;
    const isStart =
      task.taskType === "organizational" ||
      /запрос недостающих/i.test(task.name);
    return !isStart;
  });
}

export function findUnlinkedNonTerminalTasks(
  tasks: readonly LinkRuleTask[],
  links: readonly GeneratedLink[],
): LinkRuleTask[] {
  const hasSucc = new Set(links.map((l) => l.predecessorId));
  return tasks.filter((task) => {
    if (hasSucc.has(task.id)) return false;
    return task.taskType !== "expertise";
  });
}
