<!-- specode:decision-card:v1 sha:0123456789abcdef0123456789abcdef01234567 -->
## 🔴 specode — FAIL

**Risk tier:** `tier2` · **Certified SHA:** `0123456` · **Mode:** `enforce`

### 📋 Spec Changes

- Spec changed: `tests/specs/risk-tier.spec.ts`
- Test added: `covers tier ordering`

### ⚠️ Requires Human Review

**Risk tier 2** — high-blast-radius files changed:
- `src/domain/risk-tier.ts` (matched `src/domain/**`)

**1 violation(s):**
- **ESCAPE_HATCH** `src/domain/risk-tier.ts:10` — Escape hatch `as any` added in src/domain/risk-tier.ts
  - Why: It weakens the type system and hides defects the spec cannot see.
  - Fix: Give the value a precise type (or `unknown` + narrowing) instead of bypassing.

<details><summary>🔍 Machine verification</summary>

| Check | Result |
| --- | --- |
| Certified SHA | `0123456789abcdef0123456789abcdef01234567` |
| Risk tier | tier2 |
| Files changed | 2 |
| Spec lock | clean |
| Escape hatches | 1 found |
| Architecture boundaries | clean |
| Mutation score | not run |
| Runtime evidence | none recorded |
| SHA discipline | verified |
| Reverse-spec | deterministic (no LLM) |
| Duration | 42ms |

</details>
