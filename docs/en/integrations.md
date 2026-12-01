# 8. Using alongside other tools

[Back to the index](./README.md) | Previous: [7. Troubleshooting](./troubleshooting.md)

specode is not a tool for writing specs — it is a layer that watches whether specs and tests
are being quietly weakened. Because it is diff-based (only added lines are inspected) and never
touches existing code, it layers on top of your existing linters and test infrastructure
without disturbing them. This page covers how it fits with common tools.

```mermaid
flowchart LR
  subgraph make["The spec-writing side"]
    sk["Spec Kit / OpenSpec / Kiro"]
    human["Human-written tests"]
  end
  subgraph guard["The watching side (specode)"]
    lock["check / lock<br/>detect spec tampering"]
    hatch["escape hatches in added lines"]
  end
  subgraph quality["The quality side (separate layer)"]
    lint["ESLint / Semgrep"]
    mut["Stryker / PITest"]
  end
  sk -->|spec files| lock
  human -->|tests/**| lock
  lock --> card["Decision Card"]
  hatch --> card
  card --> pr["PR / merge decision"]
```

## Working with AI agents

```mermaid
flowchart TD
  agent["AI agents"]
  agent --> claude["Claude Code"]
  agent --> other["Devin / Cursor / Codex /<br/>Gemini / Copilot etc."]
  agent --> anytool["Any tool / script"]
  claude --> hook["init --with-hooks<br/>Stop hook in .claude/settings.json"]
  other --> inst["init --with-instructions<br/>block appended to AGENTS.md etc."]
  anytool --> json["check --json<br/>stable schema"]
  hook --> check["specode check"]
  inst --> check
  json --> check
```

| Agent | Integration |
| --- | --- |
| Claude Code | `specode init --with-hooks` appends a Stop hook to `.claude/settings.json` without disturbing existing settings. Violations block the end of the turn (exit 2) and the agent receives the fix |
| Devin, Cursor, Codex, Gemini, Copilot, … | `specode init --with-instructions` appends a guardrail block to `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `copilot-instructions.md` — the equivalent mechanism for agents without a hook API |
| Other tools / scripts | `check --json` returns a stable schema (`code` / `file` / `line` / `why` / `fix`) consumable by any agent |

The Stop hook command uses `npx --no-install`, so specode must be installed locally or
globally. When it is missing or fails to start, the hook fails visibly with install
instructions (exit 0 and the blocking exit 2 pass through untouched).

## Using with agent skill packs (pstack, etc.)

Skill/playbook packs for agents — like
[pstack](https://github.com/cursor/plugins/tree/main/pstack) — are a different layer, so no
conflict: skill packs raise "agent behavior" through prompts, while specode checks diffs
deterministically. Prompt-level cautions can be slipped past; specode's gate cannot. Using both
layers is the effective combination.

| pstack mechanism | Relation to specode |
| --- | --- |
| Playbooks (`/poteto-mode` dispatches tasks and opens the PR) | `specode ci` posts the Decision Card on that PR |
| `/interrogate` (multi-model diff review) | Violation codes from `check --json` can sit alongside the review as evidence |
| `/correct` (structurally fix recurring mistakes at the lint/CI layer) | specode is a concrete example of that "lint / CI layer" — spec weakening is blocked by a gate, not a note |
| Principle set (verify with the real thing, embed lessons in structure not documents, concentrate guards at boundaries, …) | Matches specode's design philosophy |

### Cautions when combining

- **Fully autonomous playbooks**: an overnight autopilot driving a stack to merge pushes
  forward, while specode's bent is to stop and hand back to a human when violations repeat.
  Auto-remediation patches that rewrite `specPaths`, the lock, or config are always rejected,
  so the "weaken the spec to pass CI" failure cannot happen — but keep the human-confirmation
  gate.
- **Parallel agents and the spec lock**: with several agents producing diffs in parallel,
  concurrent edits under `specPaths` can trip `SPEC_LOCK_VIOLATION`. Keep spec changes in
  explicit, separate tasks — never mixed into implementation tasks.
- **Cannot be embedded as a dependency**: the invariants cap runtime deps at three and require
  determinism, so skill packs or agent platforms cannot become specode dependencies. Combine
  them strictly as separate tools.

## Division of labor with quality tools

| Tool | Role | Relation to specode |
| --- | --- | --- |
| ESLint / Semgrep | Code quality / security scanning | Complementary. specode only watches "escape hatches in added lines" (`any`-ification, test skips, …) and "spec file tampering" — general code quality stays theirs |
| husky / lefthook / pre-commit | Local gates before commit | No conflict. specode rides agent hooks, not git hooks. `specode check` finishes in under 0.2s fully offline, so pre-commit hooks and Danger rules can call it too |
| Stryker / PITest | Full-fledged mutation testing | `specode mutate` is a lightweight language-agnostic version (any test command, zero added deps). For language-specific advanced mutants and detailed reports, use the dedicated tools alongside |

## Complementing Spec-Driven Development tools

No conflict with spec-writing tools either: add the specs they produce to `specPaths` and
specode watches for their decay.

| Tool | Example |
| --- | --- |
| GitHub Spec Kit | Add generated spec / plan / tasks Markdown to `specPaths` to detect stealth edits during implementation |
| OpenSpec | Just add `openspec/specs/**` to `specPaths` and it is locked |
| Kiro | `.kiro/specs/**` EARS requirement files can be locked the same way — Kiro is IDE-bound, but specode is editor-agnostic |

## CI / forge integration

```mermaid
flowchart LR
  ci["specode ci"] --> forge{"forge setting"}
  forge -->|"github (default)"| gh["GitHub API<br/>Decision Card comment<br/>+ commit status"]
  forge -->|"none"| out["Card on stdout<br/>+ exit code"]
  out --> gate["GitLab / Bitbucket /<br/>Jenkins gate on the exit code"]
```

| Environment | How to use |
| --- | --- |
| GitHub Actions | `specode ci` is the main event — Decision Card comments, commit statuses, merge-queue and auto-merge integration ([4. Using GitHub Actions](./github-actions.md)) |
| GitLab / Bitbucket / Jenkins, … | Set `forge: none` in `specode.yaml` (or `SPECODE_FORGE=none`) — the same checks run without the GitHub API and the Decision Card goes to stdout. Gate the job on the exit code |
| Any git repository | Local features (`check` / `lock` / `card` / `mutate` …) work regardless of forge |

With `forge: none`, GitHub-only commands (`resolve-threads`, `learn --open-issues`) stop with
`FORGE_UNSUPPORTED`.

## LLM providers

The AI features of `audit` / `remediate` / `learn` speak OpenAI-compatible
(`/chat/completions`) and Anthropic (`/v1/messages`) endpoints. `SPECODE_LLM_BASE_URL` and
`SPECODE_LLM_PROVIDER` switch between them, so OpenAI-compatible endpoints like Ollama,
LiteLLM, and vLLM work too. Missing API keys, timeouts, and malformed JSON all fall back to
deterministic output — always.

## Supported languages

Escape-hatch detection (`escapeHatches.languages`) covers TypeScript and Python. `check`
itself runs on any language, and spec-lock violations are detected regardless of language.
