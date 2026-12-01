/**
 * `specode completion <shell>` — print a shell completion script.
 * The script is generated from the command / option tables, so it always
 * matches the installed version. Install by redirecting into the shell's
 * completion path (the script's first line says where).
 */

import { COMPLETION_SHELLS, completionScript, isCompletionShell } from '../completion-script.js';
import type { CliFailure } from '../errors.js';
import type { CompletionShell } from '../args.js';

export interface CompletionResult {
  readonly shellName: CompletionShell;
  readonly script: string;
}

const shellFailure = (): { error: string; failure: CliFailure } => {
  const error = `specode completion needs a shell: ${COMPLETION_SHELLS.join(', ')}`;
  return {
    error,
    failure: {
      code: 'USAGE',
      message: error,
      why: 'The completion script is generated per shell; without a shell there is nothing to print.',
      fix: `Run \`specode completion ${COMPLETION_SHELLS[0]}\` (or ${COMPLETION_SHELLS.slice(1).join(' / ')}).`,
    },
  };
};

export async function cmdCompletion(
  _options: Record<string, string | boolean | undefined>,
  positionals: readonly string[],
): Promise<{
  result?: CompletionResult;
  error?: string;
  failure?: CliFailure;
}> {
  const name = positionals[0];
  if (name === undefined || !isCompletionShell(name)) return shellFailure();
  return { result: { shellName: name, script: completionScript(name) } };
}
