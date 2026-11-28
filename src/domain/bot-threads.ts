/**
 * Bot review-thread resolution policy: a thread is auto-resolvable only when
 * it is unresolved, outdated (the code under it changed), and authored by a
 * configured bot login. Human threads are never touched. Pure module.
 */

export interface ReviewThread {
  readonly id: string;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly authorLogin: string | null;
}

/**
 * Threads eligible for auto-resolve, in input order (deterministic).
 * Only `[bot]`-suffixed app accounts qualify — a tampered config must never
 * let a human login be auto-resolved.
 */
export function selectThreadsToResolve(
  threads: readonly ReviewThread[],
  botLogins: readonly string[],
): ReviewThread[] {
  const bots = new Set(botLogins);
  return threads.filter(
    (t) =>
      !t.isResolved &&
      t.isOutdated &&
      t.authorLogin !== null &&
      t.authorLogin.endsWith('[bot]') &&
      bots.has(t.authorLogin),
  );
}

/**
 * REST-style login for a GraphQL comment author. GraphQL returns a Bot
 * actor's login without the `[bot]` suffix REST uses (`github-actions`),
 * so it is appended — once — for `__typename: 'Bot'` only. Every other
 * actor type is passed through untouched, which keeps the `[bot]` rule of
 * selectThreadsToResolve meaningful: a user can never gain the suffix.
 */
export function normalizeAuthorLogin(typename: string | undefined, login: string | null | undefined): string | null {
  if (login === undefined || login === null || login === '') return null;
  return typename === 'Bot' && !login.endsWith('[bot]') ? `${login}[bot]` : login;
}
