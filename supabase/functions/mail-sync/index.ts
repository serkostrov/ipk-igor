import {
  adminClient,
  errorText,
  handleOptions,
  json,
  readJson,
  requireUser,
} from "../mail/http.ts";
import {
  loadOwnedAccount,
  markMessageRead,
  syncAccount,
  syncDue,
} from "../mail/runtime.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await readJson(req);
    const cronSecret = Deno.env.get("MAIL_CRON_SECRET") ?? "";
    const presented = req.headers.get("x-mail-cron-secret") ?? "";
    if (body.scope === "due") {
      if (!cronSecret || presented !== cronSecret) {
        return json({ error: "Нет доступа" }, 401);
      }
      await syncDue(adminClient());
      return json({ ok: true });
    }

    const user = await requireUser(req);
    if (user instanceof Response) return user;
    const accountId = typeof body.accountId === "string" ? body.accountId : "";
    if (!accountId) return json({ error: "Не указан ящик" }, 400);
    const admin = adminClient();
    const account = await loadOwnedAccount(admin, user.id, accountId);
    if (body.action === "markRead") {
      const messageId =
        typeof body.messageId === "string" ? body.messageId : "";
      if (!messageId) return json({ error: "Не указано письмо" }, 400);
      await markMessageRead(admin, account, messageId);
      return json({ ok: true });
    }
    await syncAccount(admin, account, 80);
    return json({ ok: true });
  } catch (error) {
    return json({ error: errorText(error) }, 400);
  }
});
