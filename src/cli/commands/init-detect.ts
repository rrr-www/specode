/**
 * `specode init` project detection and scaffold contents: which languages
 * and directories exist, which specode.yaml is generated, and which workflow
 * files the factory/remediation options write.
 */

import { walkFiles } from '../../adapters/fs.js';
import {
  botResolveYml,
  mergeQueueYml,
  tier0AutomergeYml,
} from '../../templates/workflow.js';
import { maintenanceYml, remediateYml } from '../../templates/workflow-loops.js';
import { VERSION } from '../../version.js';

const SRC_DIRS = ['src', 'app', 'lib', 'packages', 'services', 'cmd'];
const TEST_DIRS = ['tests', 'test', '__tests__', 'spec', 'e2e'];
const PY_MARKERS = ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'];
const TS_MARKERS = ['package.json', 'tsconfig.json', 'jsconfig.json'];

export async function detect(cwd: string): Promise<{
  brownfield: boolean;
  languages: string[];
  specGlobs: string[];
  srcGlobs: string[];
  tier0Globs: string[];
  lockExists: boolean;
}> {
  const files = await walkFiles(cwd);
  const fileSet = new Set(files.map((f) => f as string));
  const languages: string[] = [];
  if (TS_MARKERS.some((m) => fileSet.has(m)) || files.some((f) => /\.(ts|tsx|mts|cts)$/.test(f))) {
    languages.push('typescript');
  }
  if (PY_MARKERS.some((m) => fileSet.has(m)) || files.some((f) => f.endsWith('.py'))) {
    languages.push('python');
  }

  const specGlobs = new Set<string>();
  for (const d of TEST_DIRS) {
    if (files.some((f) => f.startsWith(`${d}/`))) {
      specGlobs.add(`${d}/**`);
      for (const sub of ['**/*.test.ts', '**/*.spec.ts', '**/*.test.tsx', '**/test_*.py', '**/*_test.py']) {
        if (files.some((f) => f.startsWith(`${d}/`) && matchTail(f, sub))) specGlobs.add(sub);
      }
    }
  }
  for (const g of ['**/*.spec.ts', '**/*.test.ts']) {
    if (files.some((f) => matchTail(f, g))) specGlobs.add(g);
  }

  const srcGlobs = SRC_DIRS.filter((d) => files.some((f) => f.startsWith(`${d}/`))).map((d) => `${d}/**`);
  const brownfield = srcGlobs.length > 0 || files.filter((f) => !f.startsWith('.')).length > 3;
  // All generated globs must match something — `gc` flags dead globs the
  // moment the config is written, so fallbacks are chosen by buildConfig.
  const tier0Globs = [
    ...(files.some((f) => f.startsWith('docs/')) ? ['docs/**'] : []),
    ...(files.some((f) => /^[^/]*\.md$/.test(f as string)) ? ['*.md'] : []),
    ...(fileSet.has('LICENSE') ? ['LICENSE'] : []),
  ];
  return { brownfield, languages, specGlobs: [...specGlobs], srcGlobs, tier0Globs, lockExists: fileSet.has('.specode.lock.json') };
}

function matchTail(path: string, glob: string): boolean {
  const suffix = glob.replace(/^\*\*\//, '');
  if (suffix.includes('*')) {
    const re = new RegExp(suffix.replace(/\./g, '\\.').replace(/\*/g, '[^/]*') + '$');
    return re.test(path);
  }
  return path === suffix || path.endsWith(`/${suffix}`);
}

export function buildConfig(mode: 'greenfield' | 'brownfield', det: { languages: string[]; specGlobs: string[]; srcGlobs: string[]; tier0Globs: string[]; lockExists: boolean }, wantSkills: boolean): Record<string, unknown> {
  // specPaths cannot be empty, so the fallback points at files init itself
  // writes (skills) — anything else would be an instant dead glob under `gc`.
  const specGlobs = det.specGlobs.length > 0
    ? det.specGlobs
    : wantSkills ? ['.agents/skills/**/SKILL.md'] : ['tests/**/*.spec.ts'];
  const tier2 = [...specGlobs, 'specode.yaml', ...(det.lockExists ? ['.specode.lock.json'] : [])];
  return {
    version: 1,
    mode: mode === 'greenfield' ? 'enforce' : 'observe',
    specPaths: specGlobs,
    riskTiers: { tier2, tier1: det.srcGlobs, tier0: det.tier0Globs },
    escapeHatches: {
      languages: det.languages.length > 0 ? det.languages : 'auto',
      rules: ['type_bypass', 'lint_bypass', 'test_skip'],
    },
    decisionCard: { llm: true, maxFilesForLlm: 20 },
  };
}

/** Generated workflows pin the running CLI version — never a floating @latest tag. */
export const pinVersion = (yml: string): string => yml.replaceAll('specode@latest', `specode@${VERSION}`);

export const factoryWorkflows = (): readonly { path: string; content: string }[] => [
  { path: '.github/workflows/specode-merge-queue.yml', content: mergeQueueYml() },
  { path: '.github/workflows/specode-bot-resolve.yml', content: botResolveYml() },
  { path: '.github/workflows/specode-tier0-automerge.yml', content: tier0AutomergeYml() },
  { path: '.github/workflows/specode-maintenance.yml', content: maintenanceYml() },
];
export const remediateWorkflow = (): { path: string; content: string } => ({
  path: '.github/workflows/specode-remediate.yml',
  content: remediateYml(),
});
