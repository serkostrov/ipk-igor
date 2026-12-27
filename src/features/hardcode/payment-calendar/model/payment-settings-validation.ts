import {
  getEntityFieldValueKind,
  getEntityRelationTargetId,
  resolveEntityListFieldOptions,
  type Entity,
  type EntityField,
} from "@/entities/entity";
import type { ContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";
import {
  ddsArticleKinds,
  ddsRefPath,
  type DdsSettings,
} from "../../finance-dashboards/model/dds-settings";

export type PaymentSettingsIssueKind =
  | "missing"
  | "entity"
  | "field"
  | "type"
  | "target"
  | "option"
  | "duplicate"
  | "record"
  | "dds";

export type PaymentSettingsIssue = {
  path: string;
  ref: string;
  kind: PaymentSettingsIssueKind;
  message: string;
};

type ExpectedFieldKind =
  "number" | "rate" | "daysCount" | "datetime" | "list" | "relation";

function findEntity(entities: readonly Entity[], id: string): Entity | null {
  return id ? (entities.find((item) => item.id === id) ?? null) : null;
}

function fieldMatchesKind(
  owner: Entity,
  field: EntityField,
  expected: ExpectedFieldKind,
  entities: readonly Entity[],
): boolean {
  switch (expected) {
    case "number":
      return (
        getEntityFieldValueKind(owner, field, entities) === "number" ||
        field.type === "text"
      );
    case "rate":
      return (
        getEntityFieldValueKind(owner, field, entities) === "number" ||
        field.type === "text" ||
        field.type === "list"
      );
    case "daysCount":
      return field.type === "daysCount" || field.type === "number";
    case "datetime":
      return field.type === "datetime";
    case "list":
      return field.type === "list";
    case "relation":
      return field.type === "relation" || field.type === "belonging";
  }
}

const EXPECTED_KIND_LABEL: Record<ExpectedFieldKind, string> = {
  number: "число или формула",
  rate: "число, формула или список",
  daysCount: "количество дней (daysCount)",
  datetime: "дата",
  list: "список",
  relation: "связь",
};

/**
 * Validates every entity, field, relation target, list option and DDS settings
 * compatibility for `contract_payment_settings`.
 */
export function validatePaymentCalendarSettings(
  settings: ContractPaymentSettings,
  entities: readonly Entity[],
  ddsSettings?: DdsSettings | null,
): PaymentSettingsIssue[] {
  const issues: PaymentSettingsIssue[] = [];

  const checkEntity = (path: string, id: string, required = true) => {
    if (!id) {
      if (required) {
        issues.push({
          path,
          ref: "",
          kind: "missing",
          message: "не выбрана сущность",
        });
      }
      return null;
    }
    const entity = findEntity(entities, id);
    if (!entity) {
      issues.push({
        path,
        ref: id,
        kind: "entity",
        message: `сущность ${id} не найдена`,
      });
    }
    return entity;
  };

  const deal = checkEntity("Сделка", settings.dealEntityId);
  const contract = checkEntity("Договор", settings.contractEntityId);
  const stage = checkEntity("Этап по договору", settings.stageEntityId);
  const details = checkEntity("Детали оплаты", settings.detailsEntityId);
  const dds = checkEntity("ДДС", settings.ddsEntityId);
  const article = checkEntity("Статья ДДС", settings.articleEntityId, false);
  const legal = checkEntity("Юрлицо", settings.legalEntityId, false);
  const counterparty = checkEntity(
    "Контрагент",
    settings.counterpartyEntityId,
    false,
  );
  const request = checkEntity(
    "Заявка на оплату",
    settings.requestEntityId ?? "",
    false,
  );
  const payment = checkEntity(
    "Оплата заявки",
    settings.paymentEntityId ?? "",
    false,
  );

  const checkField = (
    owner: Entity | null,
    path: string,
    fieldId: string | undefined,
    expected: ExpectedFieldKind,
    options?: { required?: boolean; targetEntityId?: string },
  ): EntityField | null => {
    const required = options?.required ?? true;
    if (!owner) return null;
    if (!fieldId) {
      if (required) {
        issues.push({
          path,
          ref: "",
          kind: "missing",
          message: "поле не выбрано",
        });
      }
      return null;
    }
    const field = owner.fields.find((item) => item.id === fieldId) ?? null;
    if (!field) {
      issues.push({
        path,
        ref: fieldId,
        kind: "field",
        message: `поле ${fieldId} удалено из «${owner.name}»`,
      });
      return null;
    }
    if (!fieldMatchesKind(owner, field, expected, entities)) {
      issues.push({
        path,
        ref: field.type,
        kind: "type",
        message: `поле «${field.name}» имеет тип «${field.type}», ожидается ${EXPECTED_KIND_LABEL[expected]}`,
      });
      return field;
    }
    if (expected === "relation" && options?.targetEntityId) {
      const targetId = getEntityRelationTargetId(field);
      if (targetId !== options.targetEntityId) {
        const expectedName =
          findEntity(entities, options.targetEntityId)?.name ??
          options.targetEntityId;
        const actualName =
          (targetId ? findEntity(entities, targetId)?.name : null) ??
          "не задана";
        issues.push({
          path,
          ref: targetId ?? "",
          kind: "target",
          message: `связь «${field.name}» ведёт в «${actualName}» вместо «${expectedName}»`,
        });
      }
    }
    return field;
  };

  // Stage bindings
  checkField(stage, "Этап → Договор", settings.stage.contract, "relation", {
    targetEntityId: settings.contractEntityId,
  });
  checkField(stage, "Этап → Начало", settings.stage.start, "datetime", {
    required: false,
  });
  checkField(stage, "Этап → Окончание", settings.stage.end, "datetime");
  const orderField = checkField(
    stage,
    "Этап → Порядок оплаты",
    settings.stage.order,
    "list",
  );
  checkField(stage, "Этап → Сумма без НДС", settings.stage.net, "number");
  checkField(stage, "Этап → Ставка НДС", settings.stage.rate, "rate", {
    required: false,
  });
  checkField(stage, "Этап → Сумма НДС", settings.stage.vat, "number", {
    required: false,
  });
  checkField(stage, "Этап → Сумма с НДС", settings.stage.gross, "number");
  checkField(
    stage,
    "Этап → Статья плана",
    settings.stage.planArticle,
    "relation",
    { required: false, targetEntityId: settings.articleEntityId },
  );
  checkField(
    stage,
    "Этап → Вид деятельности",
    settings.stage.activity,
    "list",
    {
      required: false,
    },
  );

  // Payment order list options
  if (orderField) {
    const options = resolveEntityListFieldOptions(orderField, entities);
    const optionIds = new Set(options.map((item) => item.id));
    const checkOrderOpt = (label: string, optionId: string) => {
      if (!optionId) {
        issues.push({
          path: `Порядок оплаты → ${label}`,
          ref: "",
          kind: "missing",
          message: "вариант списка не выбран",
        });
      } else if (!optionIds.has(optionId)) {
        issues.push({
          path: `Порядок оплаты → ${label}`,
          ref: optionId,
          kind: "option",
          message: `вариант ${optionId} отсутствует в списке «${orderField.name}»`,
        });
      }
    };
    checkOrderOpt("Полный аванс", settings.order.advance);
    checkOrderOpt("Частичный аванс", settings.order.mixed);
    checkOrderOpt("Постоплата", settings.order.postpay);
    const chosen = [
      settings.order.advance,
      settings.order.mixed,
      settings.order.postpay,
    ].filter(Boolean);
    if (chosen.length === 3 && new Set(chosen).size < 3) {
      issues.push({
        path: "Порядок оплаты",
        ref: chosen.join(","),
        kind: "duplicate",
        message: "выберите три разных варианта списка",
      });
    }
  }

  // Details bindings
  checkField(
    details,
    "Детали оплаты → Этап",
    settings.details.stage,
    "relation",
    {
      targetEntityId: settings.stageEntityId,
    },
  );
  checkField(
    details,
    "Детали оплаты → Аванс без НДС",
    settings.details.advanceNet,
    "number",
  );
  checkField(
    details,
    "Детали оплаты → Аванс с НДС",
    settings.details.advanceGross,
    "number",
  );
  checkField(
    details,
    "Детали оплаты → Дата аванса",
    settings.details.advanceDate,
    "datetime",
  );
  checkField(
    details,
    "Детали оплаты → Приёмка этапа",
    settings.details.acceptance,
    "daysCount",
  );
  checkField(
    details,
    "Детали оплаты → Отсрочка по договору",
    settings.details.deferral,
    "daysCount",
  );

  // Contract bindings
  checkField(contract, "Договор → Сделка", settings.contract.deal, "relation", {
    targetEntityId: settings.dealEntityId,
  });
  checkField(
    contract,
    "Договор → Сумма без НДС",
    settings.contract.net,
    "number",
    {
      required: false,
    },
  );
  checkField(
    contract,
    "Договор → Сумма с НДС",
    settings.contract.gross,
    "number",
    { required: false },
  );
  checkField(contract, "Договор → НДС", settings.contract.vat, "number", {
    required: false,
  });
  checkField(
    contract,
    "Договор → Юрлицо",
    settings.contract.legal,
    "relation",
    {
      required: false,
      targetEntityId: settings.legalEntityId,
    },
  );
  checkField(
    contract,
    "Договор → Контрагент",
    settings.contract.counterparty,
    "relation",
    { required: false, targetEntityId: settings.counterpartyEntityId },
  );
  checkField(
    contract,
    "Договор → Статья плана",
    settings.contract.planArticle,
    "relation",
    { required: false, targetEntityId: settings.articleEntityId },
  );
  checkField(
    contract,
    "Договор → Вид деятельности",
    settings.contract.activity,
    "list",
    { required: false },
  );

  // Deal bindings
  checkField(deal, "Сделка → Юрлицо", settings.deal.legal, "relation", {
    required: false,
    targetEntityId: settings.legalEntityId,
  });
  checkField(
    deal,
    "Сделка → Контрагент",
    settings.deal.counterparty,
    "relation",
    { required: false, targetEntityId: settings.counterpartyEntityId },
  );
  checkField(
    deal,
    "Сделка → Статья плана",
    settings.deal.planArticle,
    "relation",
    {
      required: false,
      targetEntityId: settings.articleEntityId,
    },
  );
  checkField(
    deal,
    "Сделка → Вид деятельности",
    settings.deal.activity,
    "list",
    {
      required: false,
    },
  );

  // DDS bindings
  checkField(dds, "ДДС → Дата", settings.dds.date, "datetime");
  checkField(dds, "ДДС → Сумма с НДС", settings.dds.gross, "number");
  checkField(dds, "ДДС → Сумма без НДС", settings.dds.net, "number", {
    required: false,
  });
  checkField(dds, "ДДС → НДС", settings.dds.vat, "number", { required: false });
  checkField(dds, "ДДС → Ставка НДС", settings.dds.rate, "rate", {
    required: false,
  });
  checkField(dds, "ДДС → Сделка", settings.dds.deal, "relation", {
    required: false,
    targetEntityId: settings.dealEntityId,
  });
  checkField(dds, "ДДС → Договор", settings.dds.contract, "relation", {
    required: false,
    targetEntityId: settings.contractEntityId,
  });
  checkField(dds, "ДДС → Этап по договору", settings.dds.stage, "relation", {
    required: false,
    targetEntityId: settings.stageEntityId,
  });
  checkField(dds, "ДДС → Юрлицо", settings.dds.legal, "relation", {
    required: false,
    targetEntityId: legal?.id,
  });
  checkField(dds, "ДДС → Контрагент", settings.dds.counterparty, "relation", {
    required: false,
    targetEntityId: counterparty?.id,
  });
  checkField(dds, "ДДС → Статья", settings.dds.article, "relation", {
    required: false,
    targetEntityId: article?.id,
  });
  const ddsDirectionField = checkField(
    dds,
    "ДДС → Движение",
    settings.dds.direction,
    "list",
  );
  const articleDirectionField = checkField(
    article,
    "Статья ДДС → Движение",
    settings.dds.articleDirection,
    "list",
    { required: false },
  );

  // DDS movement options (income / expense)
  const movementSource = ddsDirectionField ?? articleDirectionField;
  if (movementSource) {
    const options = resolveEntityListFieldOptions(movementSource, entities);
    const optionIds = new Set(options.map((item) => item.id));
    if (!settings.dds.income) {
      issues.push({
        path: "ДДС → Поступление",
        ref: "",
        kind: "missing",
        message: "вариант движения не выбран",
      });
    } else if (!optionIds.has(settings.dds.income)) {
      issues.push({
        path: "ДДС → Поступление",
        ref: settings.dds.income,
        kind: "option",
        message: `вариант ${settings.dds.income} отсутствует в списке «${movementSource.name}»`,
      });
    }
    if (!settings.dds.expense) {
      issues.push({
        path: "ДДС → Выбытие",
        ref: "",
        kind: "missing",
        message: "вариант движения не выбран",
      });
    } else if (!optionIds.has(settings.dds.expense)) {
      issues.push({
        path: "ДДС → Выбытие",
        ref: settings.dds.expense,
        kind: "option",
        message: `вариант ${settings.dds.expense} отсутствует в списке «${movementSource.name}»`,
      });
    }
    if (
      settings.dds.income &&
      settings.dds.expense &&
      settings.dds.income === settings.dds.expense
    ) {
      issues.push({
        path: "ДДС → Движение",
        ref: settings.dds.income,
        kind: "duplicate",
        message: "«Поступление» и «Выбытие» должны быть разными вариантами",
      });
    }
  }

  // Optional payment requests (planned outflows)
  if (request && settings.request) {
    const req = settings.request;
    checkField(request, "Заявка → Плановая дата", req.date, "datetime");
    const reqStageField = checkField(
      request,
      "Заявка → Стадия",
      req.stage,
      "list",
      { required: false },
    );
    checkField(request, "Заявка → Статья затрат", req.article, "relation", {
      targetEntityId: article?.id,
    });
    checkField(request, "Заявка → Сумма без НДС", req.net, "number", {
      required: false,
    });
    checkField(request, "Заявка → Сумма с НДС", req.gross, "number", {
      required: false,
    });
    if (!req.net && !req.gross) {
      issues.push({
        path: "Заявка → Сумма",
        ref: "",
        kind: "missing",
        message: "выберите поле «Сумма с НДС» или «Сумма без НДС»",
      });
    }
    checkField(request, "Заявка → НДС", req.vat, "number", { required: false });
    checkField(request, "Заявка → Ставка НДС", req.rate, "rate", {
      required: false,
    });
    checkField(request, "Заявка → Юрлицо", req.legal, "relation", {
      required: false,
      targetEntityId: legal?.id,
    });
    checkField(request, "Заявка → Контрагент", req.counterparty, "relation", {
      required: false,
      targetEntityId: counterparty?.id,
    });
    checkField(request, "Заявка → Договор", req.contract, "relation", {
      required: false,
      targetEntityId: contract?.id,
    });
    checkField(request, "Заявка → Сделка", req.deal, "relation", {
      required: false,
      targetEntityId: deal?.id,
    });
    checkField(
      request,
      "Заявка → Этап по договору",
      req.contractStage,
      "relation",
      {
        required: false,
        targetEntityId: stage?.id,
      },
    );
    if (reqStageField) {
      const stageOptions = resolveEntityListFieldOptions(
        reqStageField,
        entities,
      );
      const stageOptionIds = new Set(stageOptions.map((item) => item.id));
      for (const optionId of req.planStages) {
        if (!stageOptionIds.has(optionId)) {
          issues.push({
            path: "Заявка → Стадии в плане",
            ref: optionId,
            kind: "option",
            message: `вариант ${optionId} отсутствует в списке «${reqStageField.name}»`,
          });
        }
      }
      for (const optionId of req.paidStages) {
        if (!stageOptionIds.has(optionId)) {
          issues.push({
            path: "Заявка → Стадии «Оплачено»",
            ref: optionId,
            kind: "option",
            message: `вариант ${optionId} отсутствует в списке «${reqStageField.name}»`,
          });
        }
      }
    }
  }

  if (payment && settings.payment) {
    const pay = settings.payment;
    checkField(
      payment,
      "Оплата → Связь с заявкой",
      pay.requestLink,
      "relation",
      {
        targetEntityId: request?.id,
      },
    );
    checkField(payment, "Оплата → Плановая дата", pay.date, "datetime");
    checkField(payment, "Оплата → Стадия", pay.stage, "list", {
      required: false,
    });
    checkField(payment, "Оплата → Сумма без НДС", pay.net, "number", {
      required: false,
    });
    checkField(payment, "Оплата → Сумма с НДС", pay.gross, "number", {
      required: false,
    });
    if (!pay.net && !pay.gross) {
      issues.push({
        path: "Оплата → Сумма",
        ref: "",
        kind: "missing",
        message: "выберите поле «Сумма с НДС» или «Сумма без НДС»",
      });
    }
    checkField(payment, "Оплата → НДС", pay.vat, "number", { required: false });
  }

  // Compatibility with shared DDS settings
  if (ddsSettings) {
    if (
      ddsSettings.operations.entityId &&
      settings.ddsEntityId &&
      ddsSettings.operations.entityId !== settings.ddsEntityId
    ) {
      issues.push({
        path: "Совместимость с настройками ДДС",
        ref: ddsSettings.operations.entityId,
        kind: "dds",
        message:
          "сущность операций ДДС отличается от выбранной во вкладке «ДДС»",
      });
    }
    if (
      ddsSettings.articles.entityId &&
      settings.articleEntityId &&
      ddsSettings.articles.entityId !== settings.articleEntityId
    ) {
      issues.push({
        path: "Совместимость с настройками ДДС",
        ref: ddsSettings.articles.entityId,
        kind: "dds",
        message: "сущность статей ДДС отличается от выбранной во вкладке «ДДС»",
      });
    }
    if (
      ddsRefPath(ddsSettings.operations.status).length > 0 &&
      ddsSettings.operations.doneStatusOptions.length === 0
    ) {
      issues.push({
        path: "Настройки ДДС → Статус проведения",
        ref: "",
        kind: "dds",
        message:
          "во вкладке «ДДС» выбрано поле статуса, но не отмечены проведённые статусы («Статусы = Выполнено»)",
      });
    }
  }

  return issues;
}

function singleHopId(ref: Parameters<typeof ddsRefPath>[0]): string {
  const path = ddsRefPath(ref);
  return path.length === 1 ? path[0]! : "";
}

/**
 * Copies shared DDS/article/legal/counterparty bindings from `dds_settings`
 * into `ContractPaymentSettings`, keeping calendar-specific bindings intact.
 */
export function applyDdsSettingsToPaymentSettings(
  current: ContractPaymentSettings,
  dds: DdsSettings,
): ContractPaymentSettings {
  const ops = dds.operations;
  const articleKinds = ddsArticleKinds(dds.articles);
  const nextDate = singleHopId(ops.date);
  const nextGross = singleHopId(ops.amountWithVat);
  const nextNet = singleHopId(ops.amountWithoutVat);
  const nextRate = singleHopId(ops.vatRate ?? null);
  const nextLegal = singleHopId(ops.legalEntity);
  const nextCounterparty = singleHopId(ops.counterparty ?? null);
  const nextArticle = singleHopId(ops.article);
  const nextDirection = singleHopId(ops.movement);
  const nextArticleDirection = singleHopId(dds.articles.movement);

  return {
    ...current,
    ddsEntityId: ops.entityId ?? current.ddsEntityId,
    articleEntityId: dds.articles.entityId ?? current.articleEntityId,
    legalEntityId: dds.legalEntities.entityId ?? current.legalEntityId,
    dds: {
      ...current.dds,
      date: nextDate || current.dds.date,
      gross: nextGross || current.dds.gross,
      net: nextNet || current.dds.net,
      rate: nextRate || current.dds.rate,
      legal: nextLegal || current.dds.legal,
      counterparty: nextCounterparty || current.dds.counterparty,
      article: nextArticle || current.dds.article,
      direction: nextDirection || current.dds.direction,
      income: ops.movementIncomeOption ?? current.dds.income,
      expense: ops.movementExpenseOption ?? current.dds.expense,
      articleDirection: nextArticleDirection || current.dds.articleDirection,
    },
    planArticles:
      current.planArticles.length > 0
        ? current.planArticles
        : [...articleKinds.clients],
  };
}
