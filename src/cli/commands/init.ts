/**
 * `specode init` — create specode.yaml (+ skills + CI workflow).
 * Auto-detects greenfield vs brownfield; never destroys existing files.
 */

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { isDirectory, pathExists } from '../../adapters/fs.js';
import { toPosixPath } from '../../domain/types.js';
import { skillTemplates } from '../../templates/skills/index.js';
import { templateText } from '../../templates-data.js';
import type { Locale } from '../../domain/locale.js';
import { workflowYml } from '../../templates/workflow.js';
import { CONFIG_FILE, LOCK_FILE } from '../pipeline.js';
import { optString } from '../args.js';
import { getRepoRoot } from '../../adapters/git.js';
import { cmdLock } from './lock.js';
import { toFailure } from '../errors.js';
import type { CliFailure, CommandOutcome } from '../errors.js';
import { addonOnlyInit, installInitAddons } from './init-addons.js';
import { buildConfig, detect, factoryWorkflows, pinVersion, remediateWorkflow } from './init-detect.js';
import type { InitWarning } from '../hook-text.js';

export interface InitResult {
  readonly mode: 'greenfield' | 'brownfield';
  readonly configPath: string;
  readonly written: readonly string[];
  readonly skipped: readonly string[];
  readonly languages: readonly string[];
  readonly specPaths: readonly string[];
  readonly warnings: readonly InitWarning[]; // --with-hooks: settings merged, never replaced
}

/** init keeps what it already wrote; the failure names it and the one step left. */
function lockFailed(cause: CliFailure, written: readonly string[]): CommandOutcome<InitResult> {
  const error = `init could not generate ${LOCK_FILE}: ${cause.message}`;
  return {
    error,
    failure: {
      code: 'INIT_LOCK_FAILED',
      message: error,
      why: `${cause.why} init already wrote ${written.join(', ')}, but without the lock \`check\` and \`gc\` report the spec files as unlocked.`,
      fix: `${cause.fix.replace(/\.$/, '')}, then run \`specode lock\`.`,
      file: cause.file ?? LOCK_FILE,
      ...(cause.issues !== undefined ? { issues: cause.issues } : {}),
    },
  };
}

/** Demo files `init --example` writes; the README follows the resolved locale. */
export function exampleFiles(locale: Locale): Readonly<Record<string, string>> {
  return {
    'specode-demo/calculator.ts': templateText('demo/calculator.ts.tpl'),
    'specode-demo/calculator.spec.ts': templateText('demo/calculator.spec.ts.tpl'),
    'specode-demo/README.md': templateText(locale === 'ja' ? 'demo/readme-ja.md.tpl' : 'demo/readme-en.md.tpl'),
  };
}

export async function cmdInit(
  options: Record<string, string | boolean | undefined>,
  deps: { locale?: Locale } = {},
): Promise<CommandOutcome<InitResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const force = options['force'] === true;
  const configPath = join(cwd, CONFIG_FILE);
  if (!(await isDirectory(cwd))) {
    const error = `Directory does not exist: ${cwd}`;
    return {
      error,
      failure: {
        code: 'INIT_DIR_NOT_FOUND',
        message: error,
        why: 'init writes specode.yaml into the target directory.',
        fix: 'Create the directory first (or fix --cwd), then re-run init.',
        file: toPosixPath(cwd),
      },
    };
  }
  const configExists = await pathExists(configPath);
  if (configExists && !force && addonOnlyInit(options)) {
    const det = await detect(cwd);
    const written: string[] = [];
    const skipped: string[] = [];
    const warnings = await installInitAddons(cwd, options, written, skipped);
    return {
      result: {
        mode: det.brownfield ? 'brownfield' : 'greenfield',
        configPath: CONFIG_FILE,
        written,
        skipped,
        languages: det.languages,
        specPaths: [],
        warnings,
      },
    };
  }
  if (configExists && !force) {
    const error = `${CONFIG_FILE} already exists — pass --force to overwrite it.`;
    return {
      error,
      failure: {
        code: 'CONFIG_EXISTS',
        message: error,
        why: 'init never overwrites an existing configuration silently.',
        fix: 'Pass --force to overwrite it, or edit specode.yaml directly.',
        file: CONFIG_FILE,
      },
    };
  }
  const det = await detect(cwd);
  const mode = options['greenfield'] === true ? 'greenfield' : options['brownfield'] === true ? 'brownfield' : det.brownfield ? 'brownfield' : 'greenfield';
  const wantSkills = (options['with-skills'] === true || mode === 'greenfield') && options['no-skills'] !== true;
  const config = buildConfig(mode, det, wantSkills);
  const wantExample = options['example'] === true;
  // Cover the demo spec in specPaths only when init actually writes it —
  // a pre-existing file with the same name is the user's own document,
  // and locking it would pin something they never opted into.
  const demoSpecPath = join(cwd, 'specode-demo', 'calculator.spec.ts');
  const demoSpecWritten = wantExample && (force || !(await pathExists(demoSpecPath)));
  if (demoSpecWritten) {
    // Cover the demo spec in specPaths (+tier2) — the implementation and
    // README stay ordinary files — so the lock init writes already
    // pins the demo spec — the README exercises work immediately.
    const specPaths = [...((config as { specPaths: string[] }).specPaths ?? [])];
    if (!specPaths.includes('specode-demo/**/*.spec.ts')) specPaths.push('specode-demo/**/*.spec.ts');
    (config as { specPaths: string[] }).specPaths = specPaths;
    const tiers = (config as { riskTiers?: { tier2?: string[] } }).riskTiers;
    if (tiers?.tier2 !== undefined && !tiers.tier2.includes('specode-demo/**/*.spec.ts')) tiers.tier2.push('specode-demo/**/*.spec.ts');
  }
  const wantFactory = options['factory'] === true;
  const wantRemediation = options['with-remediation'] === true;
  if (wantFactory) {
    config['factory'] = { tier0AutoMerge: true };
  }
  const written: string[] = [];
  const skipped: string[] = [];

  await fs.writeFile(configPath, stringifyYaml(config), 'utf8');
  written.push(CONFIG_FILE);

  if (wantSkills) {
    for (const [name, content] of Object.entries(skillTemplates())) {
      const p = join(cwd, '.agents', 'skills', name, 'SKILL.md');
      const rel = toPosixPath(join('.agents', 'skills', name, 'SKILL.md'));
      if ((await pathExists(p)) && !force) {
        skipped.push(rel as string);
        continue;
      }
      await fs.mkdir(join(cwd, '.agents', 'skills', name), { recursive: true });
      await fs.writeFile(p, content, 'utf8');
      written.push(rel as string);
    }
  }

  if (options['with-ci'] === true || wantFactory || wantRemediation) {
    const p = join(cwd, '.github', 'workflows', 'specode.yml');
    const rel = '.github/workflows/specode.yml';
    if ((await pathExists(p)) && !force) {
      skipped.push(rel);
    } else {
      await fs.mkdir(join(cwd, '.github', 'workflows'), { recursive: true });
      await fs.writeFile(p, pinVersion(workflowYml()), 'utf8');
      written.push(rel);
    }
  }

  const workflows = [...(wantFactory ? factoryWorkflows() : []), ...(wantRemediation ? [remediateWorkflow()] : [])];
  for (const w of workflows) {
    const p = join(cwd, w.path);
    if ((await pathExists(p)) && !force) {
      skipped.push(w.path);
      continue;
    }
    await fs.mkdir(join(cwd, '.github', 'workflows'), { recursive: true });
    await fs.writeFile(p, pinVersion(w.content), 'utf8');
    written.push(w.path);
  }

  if (wantExample) {
    for (const [rel, content] of Object.entries(exampleFiles(deps.locale ?? 'en'))) {
      const p = join(cwd, rel);
      if ((await pathExists(p)) && !force) {
        skipped.push(rel);
        continue;
      }
      await fs.mkdir(join(cwd, 'specode-demo'), { recursive: true });
      await fs.writeFile(p, content, 'utf8');
      written.push(rel);
    }
  }

  // Lock the spec paths we just generated — otherwise `gc` flags
  // missing_lock (and `check` warns) the moment specPaths match files.
  // An existing lock is a governance artifact: only --force may replace it.
  if ((await pathExists(join(cwd, LOCK_FILE))) && !force) {
    skipped.push(LOCK_FILE);
  } else {
    let lock = await cmdLock({ cwd });
    // init --force regenerating the configuration IS the reason the contract
    // moves: attribute the relock to it instead of failing half-written.
    if (lock.result === undefined && lock.code === 'LOCK_REASON_REQUIRED') {
      lock = await cmdLock({ cwd, reason: 'specode init regenerated the configuration' });
    }
    if (lock.result === undefined) return lockFailed(toFailure('lock', lock), written);
    written.push(LOCK_FILE);
  }

  const warnings: InitWarning[] = await installInitAddons(cwd, options, written, skipped);

  // specode's checks diff against git history: initialising outside a work
  // tree writes a config that cannot guard anything yet. Still succeed — the
  // files are useful — but say so, or the first `check` failure is a surprise.
  if ((await getRepoRoot(cwd)) === null) {
    warnings.push({
      code: 'NOT_A_GIT_REPO',
      file: '.',
      reason: 'no git work tree found',
      message: 'init ran outside a git work tree: there is no git history to diff changes against.',
      why: 'Every specode check compares your changes against git history; outside a work tree there is no history to compare yet.',
      fix: 'Run `git init`, then `specode check` before the first commit — committed lines leave the diff, so initial code is only inspected beforehand; commits are only needed for history checks like `--base`.',
    });
  }

  return {
    result: {
      mode,
      configPath: CONFIG_FILE,
      written,
      skipped,
      languages: det.languages,
      specPaths: config.specPaths as string[],
      warnings,
    },
  };
}
