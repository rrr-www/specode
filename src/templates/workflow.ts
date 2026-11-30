export const WORKFLOW_YML = `name: specode

on:
  pull_request:
    # labeled/unlabeled: adding or removing \`spec-change-approved\` re-runs the gate.
    types: [opened, synchronize, reopened, labeled, unlabeled]

# Only the newest SHA on a PR is verified — older runs are cancelled.
concurrency:
  group: specode-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions:
  contents: read
  issues: write          # PR labels + the Decision Card comment (issue-comments API)
  pull-requests: write

jobs:
  specode:
    runs-on: ubuntu-latest
    steps:
      # Default ref = the PR merge commit; specode certifies the PR head SHA
      # from the event and accepts a merge commit whose parent is that head.
      # fetch-depth: 0 keeps the PR base commit in the clone for the diff.
      # No later step pushes or fetches, so the token is not left in .git/config.
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      # Step outputs: ok, tier, verdict, violations, automerge (steps.specode.outputs.*).
      - name: specode ci
        id: specode
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          SPECODE_LLM_API_KEY: \${{ secrets.SPECODE_LLM_API_KEY }}
          SPECODE_LLM_MODEL: \${{ vars.SPECODE_LLM_MODEL }}
          SPECODE_LLM_BASE_URL: \${{ vars.SPECODE_LLM_BASE_URL }}
        run: npx -y specode@latest ci
`;

/**
 * Merge Queue gate — GitHub merge queues re-run checks on the queued head;
 * the same deterministic pipeline must pass before the merge proceeds.
 * It runs \`specode ci\`, which reads the \`merge_group\` event: a spec or
 * governance change approved on the PR (\`spec-change-approved\`) stays
 * approved in the queue, and only for the diff of that one PR — the label of
 * one queued PR never covers another's changes. An offline \`specode check\`
 * cannot see labels and would reject every approved spec change here.
 */
export const MERGE_QUEUE_YML = `name: specode-merge-queue

on:
  merge_group:
    types: [checks_requested]

permissions:
  contents: read
  pull-requests: read    # the queued PR's \`spec-change-approved\` label

jobs:
  specode-merge-queue:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # The base is the merge group's own base SHA: the diff is the queued PR
      # alone, which is the only diff its approval label is applied to.
      - name: specode ci (full tree)
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          BASE_SHA: \${{ github.event.merge_group.base_sha }}
        run: npx -y specode@latest ci --no-llm --all --base "\${BASE_SHA}"
`;

/**
 * Bot review-thread auto-resolve — on every push to a PR (`synchronize`),
 * outdated threads authored by configured bot logins are resolved so
 * humans only see threads that still need a decision. It does not wait for,
 * or depend on, the result of the verification workflow.
 */
export const BOT_RESOLVE_YML = `name: specode-bot-resolve

# Runs on every push to the PR, independently of the verification result:
# only threads GitHub already marks outdated are resolved.
on:
  pull_request:
    types: [synchronize]

permissions:
  contents: read
  pull-requests: write

jobs:
  resolve-threads:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: resolve outdated bot threads
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: npx -y specode@latest resolve-threads --repo \${{ github.repository }} --pr \${{ github.event.pull_request.number }}
`;

/**
 * Tier-0 auto-merge — docs-only style diffs that pass the full gate get
 * squash auto-merged without human babysitting (Silence Until Ready).
 * The gate is the single `automerge` step output of `specode ci`: true only
 * for a PR whose diff is tier0, has zero violations (observe mode included),
 * passes, and whose specode.yaml sets `factory.tier0AutoMerge: true`.
 * A push (\`synchronize\`) disarms a previously enabled auto-merge as the
 * very first step, before anything is installed or checked; the enable step
 * re-arms it only when the gate holds for the new head. Every other run that
 * does not satisfy the gate disarms it too, so a docs-only PR cannot merge
 * unattended after riskier pushes. A disarm fires only while the PR head is
 * still the head this run was started for and the reservation predates the
 * event, so re-running an old run cannot clear a reservation armed by a
 * newer one. Requires repo setting "Allow auto-merge" and both \`specode\`
 * and \`specode-tier0-automerge\` marked required in branch protection: the
 * \`specode\` check is independent of this job and passes on non-tier0
 * diffs, so only a required \`specode-tier0-automerge\` keeps the merge
 * waiting until the disarm step has run.
 */
export const TIER0_AUTOMERGE_YML = `name: specode-tier0-automerge

on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]

# Prerequisite: mark BOTH \`specode\` (the job of the specode workflow, or the
# \`specode/verify\` status with ci.commitStatus) and this job,
# \`specode-tier0-automerge\`, required in branch protection. A push does not
# cancel an auto-merge armed for an earlier head, and a green \`specode\`
# alone never waits for this job — it also passes on non-tier0 diffs — so
# only a required \`specode-tier0-automerge\` stops GitHub merging while a
# stale reservation still stands.
#
# One run per PR: a newer push cancels the run of an older head, so a slow
# run can never arm auto-merge after a newer run has disarmed it.
concurrency:
  group: specode-tier0-automerge-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions:
  contents: write
  pull-requests: write

jobs:
  tier0-automerge:
    runs-on: ubuntu-latest
    steps:
      # A push keeps an auto-merge armed for the previous head: disarm it
      # before installing or checking anything, so the new commit cannot be
      # merged while it is still unverified. The enable step below re-arms it
      # only when the gate holds for this head. The disarm fires only while
      # the PR head is still the head this run was started for and the
      # reservation predates the event: a re-run of an old run, or an arm a
      # newer run just made for the same head, must not clear it.
      - name: disarm auto-merge before verifying a new push
        if: github.event.action == 'synchronize'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          GH_REPO: \${{ github.repository }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
          EVENT_AT: \${{ github.event.pull_request.updated_at }}
        run: |
          stale=\$(gh pr view "\${PR_NUMBER}" --json headRefOid,autoMergeRequest \
            --jq --arg head "\${HEAD_SHA}" --arg at "\${EVENT_AT}" \
            '.headRefOid == \$head and .autoMergeRequest != null and .autoMergeRequest.enabledAt < \$at')
          if [ "\${stale}" = "true" ]; then
            gh pr merge "\${PR_NUMBER}" --disable-auto
          fi
      # gh authenticates through GH_TOKEN, so git keeps no credentials.
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: install specode
        run: npm i -g specode@latest
      # specode ci writes the outputs itself (ok, tier, verdict, violations,
      # automerge). SPECODE_CI_COMMENT=off: the specode workflow owns the
      # Decision Card; this run only computes the gate. A run that fails
      # before writing leaves automerge empty, which keeps the gate closed.
      - name: gate on tier0
        id: gate
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          SPECODE_CI_COMMENT: 'off'
        run: specode ci --no-llm --base "\${BASE_SHA}" || true
      # --match-head-commit: GitHub refuses the request unless the PR head is
      # still the commit this run verified.
      - name: enable auto-merge when the gate holds
        if: steps.gate.outputs.automerge == 'true'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          GH_REPO: \${{ github.repository }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: gh pr merge "\${PR_NUMBER}" --auto --squash --match-head-commit "\${HEAD_SHA}"
      # A later push can turn a tier0 PR into tier1/2, add a violation, or
      # switch factory.tier0AutoMerge off: auto-merge armed by an earlier run
      # must not outlive that. always() keeps this step alive when the gate
      # step itself failed. The same stale guard as above keeps a re-run of
      # an old run from clearing a reservation a newer run armed.
      - name: disable auto-merge when the gate no longer holds
        if: always() && steps.gate.outputs.automerge != 'true'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          GH_REPO: \${{ github.repository }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
          EVENT_AT: \${{ github.event.pull_request.updated_at }}
        run: |
          stale=\$(gh pr view "\${PR_NUMBER}" --json headRefOid,autoMergeRequest \
            --jq --arg head "\${HEAD_SHA}" --arg at "\${EVENT_AT}" \
            '.headRefOid == \$head and .autoMergeRequest != null and .autoMergeRequest.enabledAt < \$at')
          if [ "\${stale}" = "true" ]; then
            gh pr merge "\${PR_NUMBER}" --disable-auto
          fi
`;
