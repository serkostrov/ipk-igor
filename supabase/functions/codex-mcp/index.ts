import { McpServer } from "npm:@modelcontextprotocol/sdk@1.32.2/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "npm:@modelcontextprotocol/sdk@1.32.2/server/webStandardStreamableHttp.js";
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import { z } from "npm:zod@3.25.76";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const crmUrl = Deno.env.get("CODEX_CRM_URL");
const database =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

const taskInput = z.object({
  title: z.string().trim().min(1).max(200),
  requestId: z.string().uuid().describe("A new UUID reused on retry."),
});
const taskResult = z.object({ entityId: z.string(), recordId: z.string() });

function unauthorized() {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Bearer realm="IPK CRM"' },
  });
}

Deno.serve(async (request) => {
  // This endpoint is used by local Codex clients, outside browser pages.
  if (request.headers.has("Origin")) {
    return new Response("Forbidden origin", { status: 403 });
  }
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const token = /^Bearer (ipk_pilot_[0-9a-f]{64})$/i.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];
  if (!token) return unauthorized();
  if (!database) return new Response("Service unavailable", { status: 503 });

  const { data: authenticated, error: authenticationError } =
    await database.rpc("codex_pilot_authenticate", { p_token: token });
  if (authenticationError) {
    return new Response("Service unavailable", { status: 503 });
  }
  if (authenticated !== true) return unauthorized();

  const server = new McpServer(
    { name: "ipk-crm-pilot", version: "1.0.0" },
    {
      instructions:
        "Use create_test_task only on explicit request. Reuse the same request UUID when retrying a creation.",
    },
  );
  server.registerTool(
    "create_test_task",
    {
      title: "Создать тестовую задачу",
      description:
        "Creates one CRM record in the configured test entity. Returns its card link or path.",
      inputSchema: taskInput.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ title, requestId }: z.infer<typeof taskInput>) => {
      const { data, error } = await database.rpc("codex_pilot_create_task", {
        p_token: token,
        p_request_id: requestId,
        p_title: title,
      });
      const task = taskResult.safeParse(data);
      if (error || !task.success) {
        const message =
          error?.code === "22023" || error?.code === "23505"
            ? error.message
            : "Не удалось создать тестовую задачу. Проверьте токен и настройку пилота.";
        return { isError: true, content: [{ type: "text", text: message }] };
      }

      const { entityId, recordId } = task.data;
      const path = `/e/${encodeURIComponent(entityId)}/r/${encodeURIComponent(recordId)}`;
      const url = crmUrl ? new URL(path, crmUrl).href : path;
      return {
        content: [{ type: "text", text: JSON.stringify({ recordId, url }) }],
      };
    },
  );

  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
});
