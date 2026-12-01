/**
 * specode CLI entrypoint — argv parsing, command dispatch, exit codes.
 * Output is written once and the process exits by draining the event loop
 * (`process.exitCode`), never `process.exit()` with writes still queued:
 * a piped stdout is asynchronous and would be truncated at the pipe buffer.
 */

import { parseCli, UsageError, usageFailure, wantsJson } from './cli/args.js';
import { toJsonText, JSON_VERSION } from './cli/json-schema.js';
import { versionReportSchema } from './cli/json-schema-reports.js';
import { usageText } from './cli/usage-ja.js';
import { detectLocale } from './cli/locale-source.js';
import type { CliArgs } from './cli/args.js';
import { colorsEnabled } from './cli/formatter.js';
import { resolveFormat } from './cli/format.js';
import { renderFailure, runView } from './cli/dispatch.js';
import type { CommandRunner, Rendered, RenderCtx } from './cli/dispatch.js';
import { cardView, checkView, ciView, completionView, initView, lockView } from './cli/views-core.js';
import { auditView, evidenceView, mutateView, remediateView } from './cli/views-deep.js';
import { describeView, impactView } from './cli/views-insights.js';
import { gcView, learnView, resolveThreadsView } from './cli/views-maint.js';
import { cmdInit } from './cli/commands/init.js';
import { cmdLock } from './cli/commands/lock.js';
import { cmdCheck } from './cli/commands/check.js';
import { cmdMutate } from './cli/commands/mutate.js';
import { cmdEvidence } from './cli/commands/evidence.js';
import { cmdAudit } from './cli/commands/audit.js';
import { cmdRemediate } from './cli/commands/remediate.js';
import { cmdResolveThreads } from './cli/commands/resolve-threads.js';
import { cmdCard } from './cli/commands/card.js';
import { cmdCi } from './cli/commands/ci.js';
import { cmdLearn } from './cli/commands/learn.js';
import { cmdDescribe } from './cli/commands/describe.js';
import { cmdGc } from './cli/commands/gc.js';
import { cmdImpact } from './cli/commands/impact.js';
import { cmdStats } from './cli/commands/stats.js';
import { statsView } from './cli/views-stats.js';
import { cmdCompletion } from './cli/commands/completion.js';
import { cmdSchema } from './cli/commands/schema.js';
import { schemaView } from './cli/views-maint.js';
import { commandUsageText } from './cli/usage-commands-ja.js';
import { readProcessStdin, runHook } from './cli/commands/hook.js';
import { VERSION } from './version.js';

const COMMANDS: Record<string, CommandRunner> = {
  init: (c, x) => runView('init', () => cmdInit(c.options, { locale: x.locale ?? 'en' }), initView, x),
  lock: (c, x) => runView('lock', () => cmdLock(c.options), lockView, x),
  check: (c, x) => runView('check', () => cmdCheck(c.options), checkView, x),
  mutate: (c, x) => runView('mutate', () => cmdMutate(c.options), mutateView(c.options['dry-run'] === true), x),
  evidence: (c, x) => runView('evidence', () => cmdEvidence(c.options, c.positionals), evidenceView, x),
  audit: (c, x) => runView('audit', () => cmdAudit(c.options), auditView, x),
  remediate: (c, x) => runView('remediate', () => cmdRemediate(c.options), remediateView, x),
  'resolve-threads': (c, x) => runView('resolve-threads', () => cmdResolveThreads(c.options), resolveThreadsView, x),
  // --json is never localized, so `card --json` renders the English card.
  card: (c, x) => runView('card', () => cmdCard(c.options, process.env, c.options['json'] === true ? 'en' : (x.locale ?? 'en')), cardView, x),
  ci: (c, x) => runView('ci', () => cmdCi(c.options, { locale: x.locale ?? 'en' }), ciView, x),
  learn: (c, x) => runView('learn', () => cmdLearn(c.options), learnView, x),
  // --json is never localized, so `describe --json` renders the English document.
  describe: (c, x) =>
    runView('describe', () => cmdDescribe(c.options, c.positionals, { env: process.env, locale: c.options['json'] === true ? 'en' : (x.locale ?? 'en') }), describeView, x),
  impact: (c, x) => runView('impact', () => cmdImpact(c.options, c.positionals), impactView, x),
  gc: (c, x) => runView('gc', () => cmdGc(c.options), gcView, x),
  stats: (c, x) => runView('stats', () => cmdStats(c.options), statsView, x),
  hook: (c, x) => runHook(c.positionals, c.options, x, { readStdin: () => readProcessStdin(), env: process.env }),
  help: (c, x) => {
    const text = commandUsageText(c.positionals[0] ?? '', x.locale ?? 'en');
    return Promise.resolve({ code: 0, stdout: text.endsWith('\n') ? text : `${text}\n`, stderr: '' });
  },
  completion: (c, x) => runView('completion', () => cmdCompletion(c.options, c.positionals), completionView, x),
  schema: (c, x) => runView('schema', () => cmdSchema(c.options, c.positionals), schemaView, x),
};

async function usageError(argv: readonly string[], e: UsageError): Promise<Rendered> {
  // The flags did not parse, so --cwd / --config are unknown: the default config decides.
  const locale = await detectLocale({ cwd: process.cwd(), env: process.env });
  const ctx: RenderCtx = { json: wantsJson(argv), color: false, locale };
  const r = renderFailure(e.command ?? 'specode', usageFailure(e), ctx);
  return ctx.json || e.code !== 'COMMAND_MISSING' ? r : { ...r, stderr: `${r.stderr}\n${usageText(locale)}` };
}

async function main(argv: readonly string[]): Promise<Rendered> {
  let cli: CliArgs;
  try {
    cli = parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return usageError(argv, e);
    throw e;
  }
  if (cli.options['version'] === true) {
    const stdout =
      cli.options['json'] === true
        ? toJsonText(versionReportSchema, {
            version: JSON_VERSION,
            command: 'version',
            ok: true,
            violations: [],
            specodeVersion: VERSION,
          })
        : `${VERSION}\n`;
    return { code: 0, stdout, stderr: '' };
  }
  const cwd = typeof cli.options['cwd'] === 'string' ? cli.options['cwd'] : process.cwd();
  const configPath = typeof cli.options['config'] === 'string' ? cli.options['config'] : undefined;
  const locale = await detectLocale({ cwd, configPath, env: process.env });
  const run = cli.command !== null && Object.hasOwn(COMMANDS, cli.command) ? COMMANDS[cli.command] : undefined;
  // An explicit --help is answered with the usage text even under --json;
  // a missing command without it never gets here (parseCli → COMMAND_MISSING).
  if (cli.options['help'] === true) {
    const text = cli.command === null ? usageText(locale) : commandUsageText(cli.command, locale);
    return { code: 0, stdout: text.endsWith('\n') ? text : `${text}\n`, stderr: '' };
  }
  if (run === undefined) return { code: 0, stdout: usageText(locale), stderr: '' };
  const format = resolveFormat(cli.options);
  const json = format !== 'text';
  const ctx: RenderCtx = {
    json,
    ...(format === 'sarif' ? { format: 'sarif' as const } : {}),
    color: colorsEnabled(process.env, process.stdout.isTTY === true, json) && cli.options['no-color'] !== true,
    locale,
  };
  try {
    return await run(cli, ctx);
  } catch (e) {
    return renderFailure(cli.command ?? 'specode', {
      code: 'UNEXPECTED_ERROR',
      message: e instanceof Error ? e.message : String(e),
      why: 'specode hit an error it does not classify yet.',
      fix: 'Re-run the command; if it persists, report it at https://github.com/rrr-www/specode/issues with this message.',
    }, ctx);
  }
}

main(process.argv.slice(2))
  .then((r) => {
    if (r.stdout !== '') process.stdout.write(r.stdout);
    if (r.stderr !== '') process.stderr.write(r.stderr);
    process.exitCode = r.code;
  })
  .catch((e: unknown) => {
    process.stderr.write(`✖ UNEXPECTED_ERROR: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  });
