## What & why

<!-- One paragraph: what changes and why. Link the issue if any. -->

## Checklist

- [ ] Spec-first: `tests/specs/*.spec.ts` (or e2e) written before/with the fix
- [ ] `npm run typecheck && npm run test:arch && npm run test:coverage && npm run build` — all green, zero warnings
- [ ] No spec was weakened to pass CI (if a spec legitimately changed, explain below)
- [ ] `specode check` still <200ms fast-path; heavy work stays on deep-path commands
- [ ] `specode.yaml` changes are additive-only (v0.1 configs keep working)

## Spec-change rationale (if applicable)

<!-- Required when this PR touches tests/specs, tests/arch, specode.yaml, .specode.lock.json, or .github/workflows — otherwise delete this section. -->
