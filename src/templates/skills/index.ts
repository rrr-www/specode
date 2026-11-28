import { SPECODE_FRAME_SKILL } from './specode-frame.js';
import { SPECODE_SPEC_SKILL } from './specode-spec.js';
import { SPECODE_IMPL_SKILL } from './specode-impl.js';
import { SPECODE_AUDIT_SKILL } from './specode-audit.js';

/** Skill name → SKILL.md content, deployed to .agents/skills/<name>/. */
export const SKILL_TEMPLATES: Readonly<Record<string, string>> = {
  'specode-frame': SPECODE_FRAME_SKILL,
  'specode-spec': SPECODE_SPEC_SKILL,
  'specode-impl': SPECODE_IMPL_SKILL,
  'specode-audit': SPECODE_AUDIT_SKILL,
};
