const AUTH_USER_ID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Replace auth user ids in system message text with display names. */
export function formatMessengerSystemBody(
  body: string,
  resolveName: (userId: string) => string,
): string {
  return body.replace(AUTH_USER_ID_RE, (userId) => resolveName(userId));
}
