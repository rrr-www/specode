/**
 * `specode init` — create specode.yaml (+ skills + CI workflow).
 * Auto-detects greenfield vs brownfield; never destroys existing files.
 */

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { isDirectory, pathExists } from '../../adapters/fs.js';
import { toPosixPath } from '../../domain/types.js';
import { SKILL_TEMPLATES } from '../../templates/skills/index.js';
import { WORKFLOW_YML } from '../../templates/workflow.js';
import { CONFIG_FILE, LOCK_FILE } from '../pipeline.js';
import { optString } from '../args.js';
import { getRepoRoot } from '../../adapters/git.js';
import { cmdLock } from './lock.js';
import { toFailure } from '../errors.js';
import type { CliFailure, CommandOutcome } from '../errors.js';
import { addStopHook } from './init-hooks.js';
import { installAgentInstructions } from './init-instructions.js';
import { buildConfig, detect, FACTORY_WORKFLOWS, pinVersion, REMEDIATE_WORKFLOW } from './init-detect.js';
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

export async function cmdInit(options: Record<string, string | boolean | undefined>): Promise<CommandOutcome<InitResult>> {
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
  if ((await pathExists(configPath)) && !force) {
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
  const wantSkills = options['with-skills'] === true || mode === 'greenfield';
  const config = buildConfig(mode, det, wantSkills);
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
    for (const [name, content] of Object.entries(SKILL_TEMPLATES)) {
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
      await fs.writeFile(p, pinVersion(WORKFLOW_YML), 'utf8');
      written.push(rel);
    }
  }

  const workflows = [...(wantFactory ? FACTORY_WORKFLOWS : []), ...(wantRemediation ? [REMEDIATE_WORKFLOW] : [])];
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

  const warnings: InitWarning[] = options['with-hooks'] === true ? await addStopHook(cwd, written, skipped) : [];
  if (options['with-instructions'] === true) {
    const inst = await installAgentInstructions(cwd);
    written.push(...inst.written);
    skipped.push(...inst.skipped);
    warnings.push(...inst.warnings);
  }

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
