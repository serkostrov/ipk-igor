import type { McpServer } from "npm:@modelcontextprotocol/sdk@1.32.2/server/mcp.js";
import { z } from "npm:zod@3.25.76";

const maxFileBytes = 25 * 1024 * 1024;
const maxInlineFileBytes = 128 * 1024;
const imageExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("YYYY-MM-DD");
const requestId = z
  .string()
  .uuid()
  .describe("Новый UUID для каждого действия; тот же при повторе запроса");
const fileName = z.string().trim().min(1).max(255);
const receivedFile = z.object({
  download_url: z.string().url(),
  file_id: z.string().min(1).max(200),
  mime_type: z.string().max(200).optional(),
  file_name: fileName.optional(),
});
const inlineFileFields = {
  fileName: fileName.regex(/^[^/\\]+$/, "Передайте имя файла"),
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .regex(/^[\w.+-]+\/[\w.+-]+$/),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil(maxInlineFileBytes / 3) * 4, "Файл превышает лимит 128 КиБ")
    .base64("Передайте содержимое файла в Base64")
    .describe(
      "Base64 исходных байтов файла без префикса data: и переносов строк",
    ),
};
const fileResult = z.object({ path: z.string(), fileName });
const readOnly = { readOnlyHint: true, openWorldHint: false };
const writeOpts = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const openAiFiles = { "openai/fileParams": ["files"] };

async function sha256Hex(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type HrEmployeeToolsDeps<TResult, TStorage> = {
  server: McpServer;
  request: Request;
  readRpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
  respond: (action: () => Promise<unknown>) => Promise<TResult>;
  recordLink: (entityId: unknown, recordId: unknown) => string | undefined;
  publicStorageLink: (signedUrl: string, request: Request) => string;
  taskStorage: TStorage;
  storeFile: (
    bucket: TStorage,
    path: string,
    content: Blob | ArrayBuffer,
    contentType: string,
  ) => Promise<void>;
  downloadChatFile: (
    file: z.infer<typeof receivedFile>,
    forTask?: boolean,
  ) => Promise<{ content: Blob; fileName: string }>;
  inlineBytes: (encoded: string) => ArrayBuffer;
  fileUploadId: (key: string) => Promise<string>;
  createError: (message: string) => Error;
};

type StorageLike = {
  createSignedUploadUrl: (
    path: string,
    options?: { upsert?: boolean },
  ) => Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  createSignedUrl: (
    path: string,
    expiresIn: number,
    options?: { download?: string },
  ) => Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  remove: (paths: string[]) => Promise<{ error: unknown }>;
};

export function registerHrEmployeeTools<TResult, TStorage extends StorageLike>(
  deps: HrEmployeeToolsDeps<TResult, TStorage>,
) {
  const {
    server,
    request,
    readRpc,
    respond,
    recordLink,
    publicStorageLink,
    taskStorage,
    storeFile,
    downloadChatFile,
    inlineBytes,
    fileUploadId,
    createError,
  } = deps;

  const employeeId = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("ID карточки сотрудника (employeeId из search_employees)");

  const searchEmployees = z.object({
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Часть ФИО, email или номера трудового договора"),
    legalEntity: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Юрлицо-работодатель (ID записи или часть названия)"),
    status: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Фильтр по статусу сотрудника (например, Работаю, Уволен)"),
    limit: z.number().int().min(1).max(50).default(20),
  });
  server.registerTool(
    "search_employees",
    {
      title: "Найти карточку сотрудника (кадры)",
      description:
        "Ищет карточки сотрудников по ФИО, юрлицу-работодателю, номеру трудового договора или email с учётом прав роли. Возвращает ambiguous: true, если найдено несколько совпадений — в этом случае уточните у пользователя перед любыми правками или загрузкой документов.",
      inputSchema: searchEmployees.shape,
      annotations: readOnly,
    },
    ({ query, legalEntity, status, limit }: z.infer<typeof searchEmployees>) =>
      respond(async () => {
        const data = z
          .object({
            entityId: z.string(),
            employees: z.array(z.record(z.unknown())),
          })
          .passthrough()
          .parse(
            await readRpc("codex_employee_search", {
              p_query: query ?? null,
              p_legal_entity: legalEntity ?? null,
              p_status: status ?? null,
              p_limit: limit,
            }),
          );
        return {
          ...data,
          employees: data.employees.map((item: Record<string, unknown>) => ({
            ...item,
            url: recordLink(data.entityId, item.employeeId),
          })),
        };
      }),
  );

  server.registerTool(
    "get_employee_card",
    {
      title: "Открыть карточку сотрудника и кадровые документы",
      description:
        "Возвращает доступные вашей роли поля карточки сотрудника (с флагом editable и вариантами списков), дерево вкладки «Документы» (включая список трудовых договоров contracts и привязанных к ним допсоглашений) и справочники юрлиц/отделов.",
      inputSchema: { employeeId },
      annotations: readOnly,
    },
    ({ employeeId }: { employeeId: string }) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_employee_get", {
            p_employee_id: employeeId,
          }),
        );
        return {
          ...data,
          url: recordLink(data.entityId, data.employeeId),
        };
      }),
  );

  const employeeFieldValue = z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    z.null(),
  ]);
  const updateEmployeeCard = z.object({
    employeeId,
    fields: z
      .record(employeeFieldValue)
      .describe(
        "Поля для обновления: ключ — точное название поля (например, «Паспорт (серия, номер)», «Номер трудового договора», «Дата приема на работу») или его ID из get_employee_card. Поле «Роль» и вычисляемые поля изменять нельзя",
      ),
    dryRun: z
      .boolean()
      .default(true)
      .describe(
        "true (по умолчанию) — только предпросмотр изменений (было → станет) без сохранения; false — применить изменения после подтверждения пользователя",
      ),
    requestId: requestId
      .optional()
      .describe("Обязателен при dryRun: false (новый UUID для сохранения)"),
  });
  server.registerTool(
    "update_employee_card",
    {
      title: "Заполнить или изменить поля карточки сотрудника",
      description:
        "Проверяет права роли на каждое поле и либо возвращает предпросмотр изменений (dryRun: true — ничего не сохраняет), либо сохраняет правки (dryRun: false с requestId) с записью в историю карточки. Всегда сначала вызывайте dryRun: true и показывайте пользователю, какие поля будут изменены. Структуру карточки и роль/права не меняет.",
      inputSchema: updateEmployeeCard.shape,
      annotations: writeOpts,
    },
    ({
      employeeId,
      fields,
      dryRun,
      requestId,
    }: z.infer<typeof updateEmployeeCard>) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_employee_update", {
            p_employee_id: employeeId,
            p_fields: fields,
            p_dry_run: dryRun,
            p_request_id: requestId ?? null,
          }),
        );
        return {
          ...data,
          url: recordLink(data.entityId, data.employeeId),
        };
      }),
  );

  server.registerTool(
    "prepare_employee_document_upload",
    {
      title: "Получить ссылку для загрузки кадрового документа",
      description:
        "Выдаёт подписанную ссылку PUT для загрузки исходного PDF/скана сотрудника (до 25 МБ) без изменений. После PUT передайте uploadId, fileName и тот же requestId в attach_employee_documents(dryRun: false).",
      inputSchema: { employeeId, requestId },
      annotations: { ...writeOpts, idempotentHint: false },
    },
    ({ employeeId, requestId }: { employeeId: string; requestId: string }) =>
      respond(async () => {
        const { prefix } = z.object({ prefix: z.string() }).parse(
          await readRpc("codex_employee_file_target", {
            p_employee_id: employeeId,
            p_request_id: requestId,
          }),
        );
        const uploadId = crypto.randomUUID();
        const { data, error } = await taskStorage.createSignedUploadUrl(
          prefix + uploadId,
          { upsert: false },
        );
        if (error || !data) {
          throw createError("Не удалось создать ссылку для загрузки");
        }
        return {
          uploadId,
          uploadUrl: publicStorageLink(data.signedUrl, request),
          method: "PUT",
          maxBytes: maxFileBytes,
        };
      }),
  );

  const uploadEmployeeDocument = z.object({
    employeeId,
    requestId,
    ...inlineFileFields,
  });
  server.registerTool(
    "upload_employee_document",
    {
      title: "Загрузить небольшой кадровый документ (до 128 КиБ)",
      description:
        "Принимает исходные байты файла в Base64 (до 128 КиБ), сохраняет в хранилище и возвращает uploadId + contentSha256 для attach_employee_documents(dryRun: false) с тем же requestId.",
      inputSchema: uploadEmployeeDocument.shape,
      annotations: writeOpts,
    },
    ({
      employeeId,
      requestId,
      fileName,
      mimeType,
      contentBase64,
    }: z.infer<typeof uploadEmployeeDocument>) =>
      respond(async () => {
        const { prefix } = z.object({ prefix: z.string() }).parse(
          await readRpc("codex_employee_file_target", {
            p_employee_id: employeeId,
            p_request_id: requestId,
          }),
        );
        const bytes = inlineBytes(contentBase64);
        const contentSha256 = await sha256Hex(bytes);
        const uploadId = await fileUploadId(
          JSON.stringify([employeeId, fileName, contentSha256]),
        );
        const contentType =
          imageExtensions[mimeType] || mimeType === "application/pdf"
            ? mimeType
            : "application/octet-stream";
        await storeFile(taskStorage, prefix + uploadId, bytes, contentType);
        return {
          uploadId,
          fileName,
          contentSha256,
          size: bytes.byteLength,
          mimeType: contentType,
        };
      }),
  );

  const employeeDocumentSpec = z.object({
    fileName: fileName.describe(
      "Исходное имя файла (например, «ТД №12 Иванов.pdf»)",
    ),
    documentKind: z
      .enum(["employment_contract", "addendum", "other"])
      .describe(
        "employment_contract — трудовой договор; addendum — допсоглашение (привязывается к своему договору и не заменяет его); other — прочий кадровый документ (Паспорт, СНИЛС, Приказы и т.д.)",
      ),
    contractKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Название/ключ трудового договора (например, «ТД №12 от 01.03.2026»). Обязателен для employment_contract; для addendum может использоваться для привязки к договору из карточки или из этого же пакета",
      ),
    contractFolderId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для addendum: ID папки договора (folderId из documentsTab.contracts в get_employee_card)",
      ),
    contractEntryId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для addendum: ID файла трудового договора (entryId из documentsTab.contracts)",
      ),
    addendumNumber: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Номер допсоглашения (опционально)"),
    addendumDate: date
      .optional()
      .describe("Дата допсоглашения YYYY-MM-DD (опционально)"),
    folderId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для documentKind: other — ID целевой папки во вкладке «Документы»",
      ),
    folderName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для documentKind: other — название папки из вкладки «Документы» (например, «Паспорт», «Приказы», «СНИЛС»)",
      ),
    uploadId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "uploadId из prepare_employee_document_upload или upload_employee_document (при dryRun: false, если файл не передан в files)",
      ),
    fileIndex: z
      .number()
      .int()
      .min(0)
      .max(19)
      .optional()
      .describe(
        "Индекс соответствующего файла в массиве files (если файлы переданы как вложения ChatGPT)",
      ),
    contentSha256: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{64}$/i)
      .optional()
      .describe("SHA-256 содержимого файла в hex для точной дедупликации"),
    size: z.number().int().min(1).max(maxFileBytes).optional(),
    mimeType: z.string().trim().max(200).optional(),
  });

  const attachEmployeeDocuments = z.object({
    employeeId,
    documents: z
      .array(employeeDocumentSpec)
      .min(1)
      .max(20)
      .describe(
        "Один документ или пакет до 20 документов (можно передавать трудовой договор и его допсоглашения в одном пакете)",
      ),
    files: z
      .array(receivedFile)
      .max(20)
      .optional()
      .describe(
        "Исходные вложения ChatGPT с file_id и download_url (сопоставляются с documents по fileIndex или порядку)",
      ),
    dryRun: z
      .boolean()
      .default(true)
      .describe(
        "true (по умолчанию) — предпросмотр без загрузки (покажет целевые папки, привязку ДС к договору, дубли и неоднозначности); false — прикрепить файлы после подтверждения",
      ),
    requestId: requestId
      .optional()
      .describe(
        "Обязателен при dryRun: false (тот же UUID, что при upload/prepare)",
      ),
  });

  server.registerTool(
    "attach_employee_documents",
    {
      title: "Прикрепить кадровые документы в карточку сотрудника",
      description:
        "Прикрепляет исходные PDF/сканы (трудовой договор, допсоглашения, прочие кадровые файлы) во вкладку «Документы» карточки сотрудника, а не в комментарии. Поддерживает один документ и пакет (до 20 файлов). При dryRun: true показывает план загрузки, дубли и блокировки без записи; при dryRun: false сохраняет файлы, привязывает ДС к своему договору без замены и пропускает дубли.",
      inputSchema: attachEmployeeDocuments.shape,
      annotations: writeOpts,
      _meta: openAiFiles,
    },
    ({
      employeeId,
      documents,
      files = [],
      dryRun,
      requestId,
    }: z.infer<typeof attachEmployeeDocuments>) =>
      respond(async () => {
        const preparedDocs: Array<Record<string, unknown>> = documents.map(
          (doc: z.infer<typeof employeeDocumentSpec>) => ({ ...doc }),
        );

        if (!dryRun && files.length > 0) {
          if (!requestId) {
            throw createError(
              "Для загрузки документов передайте requestId (UUID)",
            );
          }
          const { prefix } = z.object({ prefix: z.string() }).parse(
            await readRpc("codex_employee_file_target", {
              p_employee_id: employeeId,
              p_request_id: requestId,
            }),
          );

          let totalBytes = 0;
          for (let i = 0; i < preparedDocs.length; i += 1) {
            const doc = preparedDocs[i]!;
            if (typeof doc.uploadId === "string" && doc.uploadId) continue;
            const idx = typeof doc.fileIndex === "number" ? doc.fileIndex : i;
            const chatFile = files[idx];
            if (!chatFile) continue;

            const downloaded = await downloadChatFile(chatFile, true);
            const buffer = await downloaded.content.arrayBuffer();
            totalBytes += buffer.byteLength;
            if (totalBytes > 100 * 1024 * 1024) {
              throw createError(
                "Суммарный размер пакета файлов превышает 100 МБ",
              );
            }
            const sha = await sha256Hex(buffer);
            const uploadId = await fileUploadId(
              `${employeeId}:${requestId}:${chatFile.file_id}:${i}`,
            );
            await storeFile(
              taskStorage,
              prefix + uploadId,
              buffer,
              downloaded.content.type,
            );
            doc.uploadId = uploadId;
            doc.contentSha256 = doc.contentSha256 ?? sha;
            doc.size = buffer.byteLength;
            doc.mimeType = doc.mimeType ?? downloaded.content.type;
            if (!doc.fileName) doc.fileName = downloaded.fileName;
          }
        }

        const raw = z
          .object({
            cleanupPaths: z.array(z.string()).optional(),
          })
          .passthrough()
          .parse(
            await readRpc("codex_employee_attach_documents", {
              p_employee_id: employeeId,
              p_documents: preparedDocs,
              p_dry_run: dryRun,
              p_request_id: requestId ?? null,
            }),
          );

        const { cleanupPaths = [], ...result } = raw;
        if (cleanupPaths.length > 0) {
          await taskStorage.remove(cleanupPaths).catch(() => {});
        }
        return {
          ...result,
          url: recordLink(result.entityId, result.employeeId),
        };
      }),
  );

  server.registerTool(
    "download_employee_document",
    {
      title: "Скачать кадровый документ сотрудника",
      description:
        "Выдаёт временную ссылку на скачивание файла из вкладки «Документы» карточки сотрудника по правам роли.",
      inputSchema: {
        employeeId,
        entryId: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("entryId документа из get_employee_card"),
      },
      annotations: readOnly,
    },
    ({ employeeId, entryId }: { employeeId: string; entryId: string }) =>
      respond(async () => {
        const { path, fileName } = fileResult.parse(
          await readRpc("codex_employee_document_path", {
            p_employee_id: employeeId,
            p_entry_id: entryId,
          }),
        );
        const { data, error } = await taskStorage.createSignedUrl(path, 600, {
          download: fileName,
        });
        if (error || !data) {
          throw createError("Не удалось создать ссылку для скачивания");
        }
        return {
          fileName,
          downloadUrl: publicStorageLink(data.signedUrl, request),
          expiresIn: 600,
        };
      }),
  );
}
