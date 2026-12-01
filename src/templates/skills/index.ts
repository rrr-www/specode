import { templateText } from '../../templates-data.js';

/** Skill name → SKILL.md content, deployed to .agents/skills/<name>/. */
export const skillTemplates = (): Readonly<Record<string, string>> => ({
  'specode-frame': templateText('skills/specode-frame.md'),
  'specode-spec': templateText('skills/specode-spec.md'),
  'specode-impl': templateText('skills/specode-impl.md'),
  'specode-audit': templateText('skills/specode-audit.md'),
  'specode-mode': templateText('skills/specode-mode.md'),
});
