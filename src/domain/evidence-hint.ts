/**
 * Fix-hint commands for evidence violations. Pure module — no I/O.
 */

const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX-shell quoting for one argument of a suggested command (safe words stay bare). */
export function shellQuote(arg: string): string {
  return SHELL_SAFE.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** `--config <path> ` (trailing space) for a hint, or '' when `configArg` is undefined. */
export function configFlag(configArg: string | undefined): string {
  if (configArg === undefined) return '';
  // `--config=-x` cannot read `-x` as a flag.
  return `--config${configArg.startsWith('-') ? '=' : ' '}${shellQuote(configArg)} `;
}

/**
 * The command that records evidence for `kind`, as a Fix hint: the child
 * command always follows `--` (the CLI rejects it before `--`), arguments are
 * shell-quoted, and a missing kind / command stays a `<placeholder>`.
 * `configArg` is the `--config` value as the user would type it (relative to
 * the cwd, POSIX); it is omitted for the default `specode.yaml` in the cwd,
 * so the hint records into the same evidence file the reporting command read.
 */
export function evidenceCommandHint(kind: string | null, command?: readonly string[], configArg?: string): string {
  const k = kind === null ? '<kind>' : shellQuote(kind);
  // `--kind -x` would read `-x` as a flag; `--kind=-x` cannot.
  const flag = kind !== null && kind.startsWith('-') ? `--kind=${k}` : `--kind ${k}`;
  const cmd = command === undefined ? '<command...>' : command.map(shellQuote).join(' ');
  return `specode evidence ${configFlag(configArg)}${flag} -- ${cmd}`;
}
