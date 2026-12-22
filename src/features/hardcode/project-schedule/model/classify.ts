import {
  matchKitCode,
  SCHEDULE_KITS,
  type ScheduleDocumentType,
  type ScheduleTaskType,
} from "./catalog";

export type ClassifiedTask = {
  taskType: ScheduleTaskType;
  documentType: ScheduleDocumentType;
  kitCode: string | null;
  isMilestone: boolean;
  confidence: number;
};

function includesAny(text: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => text.includes(pattern));
}

/** Classify a department-task row by name (ТЗ §5.2). */
export function classifyScheduleTaskName(
  name: string,
  options?: {
    departmentKits?: readonly string[];
    departmentSections?: readonly string[];
    catalogKits?: readonly string[];
  },
): ClassifiedTask {
  const raw = name.trim();
  const text = raw.toLocaleLowerCase("ru").replace(/\s+/g, " ");
  const kits = [
    ...(options?.departmentKits ?? []),
    ...(options?.departmentSections ?? []),
    ...(options?.catalogKits ?? SCHEDULE_KITS),
  ];

  if (includesAny(text, ["экспертиз"])) {
    return {
      taskType: "expertise",
      documentType: "Экспертиза",
      kitCode: null,
      isMilestone: true,
      confidence: 0.98,
    };
  }
  if (includesAny(text, ["отработка замечан", "согласование документации"])) {
    return {
      taskType: "remarks",
      documentType: "Прочее",
      kitCode: null,
      isMilestone: false,
      confidence: 0.95,
    };
  }
  if (includesAny(text, ["нормоконтроль"])) {
    return {
      taskType: "normocontrol",
      documentType: "НК",
      kitCode: null,
      isMilestone: false,
      confidence: 0.97,
    };
  }
  if (includesAny(text, ["подготовка задания"])) {
    return {
      taskType: "assignment",
      documentType: "Задание",
      kitCode: null,
      isMilestone: false,
      confidence: 0.97,
    };
  }
  if (
    includesAny(text, [
      "согласование тс",
      "согласование расположения",
      "согласование с заказчиком",
    ])
  ) {
    return {
      taskType: "customer_approval",
      documentType: "Согласование",
      kitCode: null,
      isMilestone: true,
      confidence: 0.95,
    };
  }
  if (
    includesAny(text, [
      "изыскан",
      "обследование строительных",
      "инженерно-",
    ])
  ) {
    return {
      taskType: "survey",
      documentType: "Изыскания",
      kitCode: null,
      isMilestone: false,
      confidence: 0.95,
    };
  }
  if (
    includesAny(text, [
      "запрос недостающих",
      "командировка",
    ])
  ) {
    return {
      taskType: "organizational",
      documentType: "Прочее",
      kitCode: null,
      isMilestone: false,
      confidence: 0.95,
    };
  }
  if (text === "ппо" || text.startsWith("ппо ")) {
    return {
      taskType: "survey",
      documentType: "ППО",
      kitCode: null,
      isMilestone: false,
      confidence: 0.9,
    };
  }
  if (
    includesAny(text, [
      "технологическ",
      "разработка ол",
      "опросн",
      "тех.регламент",
      "техрегламент",
      "выполнение расчетов",
      "прочностн",
      "изометрическ",
      "монтажных чертеж",
      "расчет строительных",
    ])
  ) {
    return {
      taskType: "design_study",
      documentType: "Прочее",
      kitCode: null,
      isMilestone: false,
      confidence: 0.85,
    };
  }

  let documentType: ScheduleDocumentType = "Прочее";
  let confidence = 0.7;
  if (/\bпсср\b|псср /.test(text) || text.includes("псср")) {
    documentType = "ПССР";
    confidence = 0.92;
  } else if (/\bпд\b|разработка пд/.test(text)) {
    documentType = "ПД";
    confidence = 0.92;
  } else if (/\bрд\b|разработка рд/.test(text)) {
    documentType = "РД";
    confidence = 0.92;
  } else if (/\bотр\b|разработка отр/.test(text)) {
    documentType = "ОТР";
    confidence = 0.92;
  }

  if (
    documentType !== "Прочее" ||
    includesAny(text, ["разработка", "оформление тома", "спецраздел"])
  ) {
    const kitCode = matchKitCode(raw, kits);
    return {
      taskType: "documentation",
      documentType: documentType === "Прочее" ? "РД" : documentType,
      kitCode,
      isMilestone: false,
      confidence: kitCode ? confidence : Math.min(confidence, 0.8),
    };
  }

  return {
    taskType: "other",
    documentType: "Прочее",
    kitCode: null,
    isMilestone: false,
    confidence: 0.4,
  };
}
