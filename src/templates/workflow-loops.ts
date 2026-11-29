/**
 * Workflows for the self-running loops: the weekly maintenance run (entropy
 * sweep + Harness-Gap Loop) and the bounded auto-remediation loop on PRs.
 * Same hygiene as workflow.ts: explicit least permissions, no persisted
 * checkout credentials, and no `${{ … }}` expanded inside a `run:` script.
 */

/**
 * Weekly maintenance (`init --factory`): `specode gc` reports entropy (a
 * failing job is the signal), then `specode learn --open-issues` files each
 * new prevention proposal as one `specode-learn` issue.
 */
export const MAINTENANCE_YML = `name: specode-maintenance

on:
  schedule:
    - cron: '17 3 * * 1'   # weekly, Monday 03:17 UTC
  workflow_dispatch:

concurrency:
  group: specode-maintenance
  cancel-in-progress: false

permissions:
  contents: read
  issues: write          # learn --open-issues files one issue per new proposal

jobs:
  maintenance:
    runs-on: ubuntu-latest
    steps:
      # Full history: learn mines reverts and hotfixes from the commit log.
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: install specode
        run: npm i -g specode@latest
      - name: entropy sweep
        run: specode gc
      # always(): the Harness-Gap Loop runs even when gc found entropy.
      - name: harness-gap loop
        if: always()
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: specode learn --open-issues
`;

/**
 * Auto-remediation loop (`init --with-remediation`). Runs only for branches
 * of this repository (a fork PR's code never gets the LLM key or a push
 * token). \`specode remediate\` loops at most \`remediation.maxAttempts\` times
 * and never edits spec, config, lock or workflow files; the fix commit is
 * pushed with SPECODE_PUSH_TOKEN (a commit pushed with GITHUB_TOKEN would
 * not re-run the specode workflow). Without that secret nothing is pushed.
 * \`.specode/remediate.json\` is committed with the fix so the circuit
 * breaker holds across runs (also when it only records that the loop found
 * nothing it may edit). \`remediate\` empties it only when no violation is
 * left; that reset is pushed when the committed file still holds attempts or
 * a halt, so a human fix gives later violations the full attempt budget again.
 * An empty file that was never committed is not pushed. The state file is read
 * directly, so a git-ignored `.specode/` still gets its records pushed. On a
 * PR labelled `spec-change-approved` the loop runs with `--allow-spec-change`,
 * the same acknowledgement `specode ci` applies, so a halt record matches. Set
 * \`remediation.auto: true\` only once both secrets exist: with it, a failing
 * card waits for this loop, and a loop that cannot run would keep it silent.
 */
export const REMEDIATE_YML = `name: specode-remediate

on:
  pull_request:
    # labeled/unlabeled: adding or removing \`spec-change-approved\` changes the active violations.
    types: [opened, synchronize, reopened, labeled, unlabeled]

# One run per PR; any other label event gets its own group, so it never cancels a running loop.
concurrency:
  group: specode-remediate-\${{ github.event.pull_request.number }}\${{ (github.event.action == 'labeled' || github.event.action == 'unlabeled') && github.event.label.name != 'spec-change-approved' && format('-label-{0}', github.run_id) || '' }}
  cancel-in-progress: true

# The push uses SPECODE_PUSH_TOKEN, so GITHUB_TOKEN only needs to read.
permissions:
  contents: read

jobs:
  remediate:
    if: github.event.pull_request.head.repo.full_name == github.repository && ((github.event.action != 'labeled' && github.event.action != 'unlabeled') || github.event.label.name == 'spec-change-approved')
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: install specode
        run: npm i -g specode@latest
      # Exit 1 (violations left, or the breaker stopped) must not skip the push of partial fixes.
      # With \`spec-change-approved\` the loop acknowledges the approved change exactly like \`specode ci\`,
      # so both compute the same violation signature (a halt record matches); spec, config, lock and
      # workflow files stay frozen for the loop either way.
      - name: remediate
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          SPEC_CHANGE_APPROVED: \${{ contains(github.event.pull_request.labels.*.name, 'spec-change-approved') }}
          SPECODE_LLM_API_KEY: \${{ secrets.SPECODE_LLM_API_KEY }}
          SPECODE_LLM_MODEL: \${{ vars.SPECODE_LLM_MODEL }}
          SPECODE_LLM_BASE_URL: \${{ vars.SPECODE_LLM_BASE_URL }}
        run: |
          if [ -z "\${SPECODE_LLM_API_KEY}" ]; then
            echo "::warning title=specode::SPECODE_LLM_API_KEY is not set: remediate cannot propose fixes."
            exit 0
          fi
          if [ "\${SPEC_CHANGE_APPROVED}" = "true" ]; then
            specode remediate --base "\${BASE_SHA}" --allow-spec-change || true
          else
            specode remediate --base "\${BASE_SHA}" || true
          fi
      - name: push the fix
        env:
          GH_TOKEN: \${{ secrets.SPECODE_PUSH_TOKEN }}
          HEAD_REF: \${{ github.event.pull_request.head.ref }}
        run: |
          if [ -z "\${GH_TOKEN}" ]; then
            echo "::warning title=specode::SPECODE_PUSH_TOKEN is not set: the fix is not pushed."
            exit 0
          fi
          state=.specode/remediate.json
          if [ -z "\$(git status --porcelain -- . ':(exclude).specode')" ]; then
            # Only the loop's state may have changed. Read the file itself: \`git status\` hides a new
            # record when .specode/ is git-ignored. Push a new attempt or halt record (the halt is how
            # \`specode ci\` learns that nothing editable is left), or the reset of a committed state
            # once no violation is left (it restores the attempt budget). An untracked state that is
            # empty or not valid JSON is never pushed.
            if [ ! -f "\${state}" ]; then
              exit 0
            fi
            # A fresh state is pushed only as valid JSON — carrying a new
            # attempt or halt, or an empty reset overriding a tracked
            # codespec-era state that still holds attempts or a halt.
            legacy_state=.codespec/remediate.json
            legacy_has_memory=false
            if git ls-files --error-unmatch "\${legacy_state}" >/dev/null 2>&1 && jq -e '(.attempts | length) > 0 or has("halt")' "\${legacy_state}" >/dev/null 2>&1; then
              legacy_has_memory=true
            fi
            if [ -z "\$(git ls-files -- "\${state}")" ]; then
              if ! jq -e 'type == "object"' "\${state}" >/dev/null 2>&1; then
                exit 0
              fi
              if ! jq -e '(.attempts | length) > 0 or has("halt")' "\${state}" >/dev/null && [ "\${legacy_has_memory}" = "false" ]; then
                exit 0
              fi
            fi
            git add -f -- "\${state}"
          else
            # Stage the patch without .specode/ (an exclude pathspec fails once .specode/ is git-ignored).
            git add -A -- .
            git reset -q -- .specode
            if [ -f "\${state}" ]; then git add -f -- "\${state}"; fi
          fi
          staged=\$(git diff --cached --name-only)
          # Nothing differs from HEAD (e.g. the committed state is unchanged): no commit, no push.
          if [ -z "\${staged}" ]; then
            exit 0
          fi
          # Defense in depth: remediate never edits these, so a change here is refused.
          if printf '%s\\n' "\${staged}" | grep -E '^(\\.github/|specode\\.ya?ml$|\\.specode\\.lock\\.json$)'; then
            echo "refusing to push changes to governance files" >&2
            exit 1
          fi
          # Every file the lock pins (specPaths) is frozen for remediation too.
          if [ -f .specode.lock.json ] && printf '%s\\n' "\${staged}" | grep -Fx -f <(jq -r '.files | keys[]' .specode.lock.json); then
            echo "refusing to push changes to locked spec files" >&2
            exit 1
          fi
          # A new file under specPaths is not in the lock yet: re-lock into the work tree to list
          # every spec file the patch adds, changes or removes, then put the committed lock back.
          # When only the loop's state is staged, a spec file HEAD already holds unlocked is not
          # part of this push: then only a staged path counts.
          if [ -f .specode.lock.json ]; then
            relock=\$(specode lock --json --reason 'push-gate specPaths inspection')
            git checkout -- .specode.lock.json
            if [ "\${staged}" = "\${state}" ]; then
              if printf '%s' "\${relock}" | jq -e --arg s "\${state}" '(.added + .changed + .removed) | any(.[]; . == \$s)' >/dev/null; then
                echo "refusing to push changes under specPaths" >&2
                exit 1
              fi
            elif printf '%s' "\${relock}" | jq -e '(.added + .changed + .removed) | length > 0' >/dev/null; then
              echo "refusing to push changes under specPaths" >&2
              exit 1
            fi
          fi
          git -c user.name='specode[bot]' -c user.email='specode-bot@users.noreply.github.com' \\
            commit -m 'fix: apply specode remediate patch'
          gh auth setup-git
          git push origin "HEAD:refs/heads/\${HEAD_REF}"
`;
