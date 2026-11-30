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
 * The same `specode ci` run (SPECODE_AUTOMERGE_DISARM=on) also disarms a
 * stale auto-merge reservation — one the API reports while the PR head is
 * still the head this run was started for and that predates the event —
 * through a validated GraphQL call, so re-running an old run cannot clear a
 * reservation a newer one armed. The disarm happens once, inside `specode ci`
 * before the diff is inspected (not as a separate before-checkout step), and
 * the result is the `automerge_disarm` step output; a dedicated step then
 * fails the job unless a same-repository PR reached a confirmed state, so a
 * push can never merge on an old reservation once this run finishes,
 * whatever the gate's outcome. Requires repo setting "Allow auto-merge" and
 * both \`specode\` and \`specode-tier0-automerge\` marked required in branch
 * protection: the \`specode\` check is independent of this job and passes on
 * non-tier0 diffs, so only a required \`specode-tier0-automerge\` keeps the
 * merge waiting until the disarm inside this job has run.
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
    # The check name branch protection must require; without it GitHub would
    # report the job id \`tier0-automerge\` instead.
    name: specode-tier0-automerge
    runs-on: ubuntu-latest
    steps:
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
      # automerge, automerge_disarm). SPECODE_CI_COMMENT=off: the specode
      # workflow owns the Decision Card; the disarm's API check still runs.
      # A run that fails before writing keeps the gate closed and fails the
      # disarm confirmation below.
      # SPECODE_AUTOMERGE_DISARM=on: the run first clears a stale auto-merge
      # reservation (head still this event's, arm predating the event), so a
      # push cannot merge on an older head's arm.
      - name: gate on tier0
        id: gate
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          SPECODE_CI_COMMENT: 'off'
          SPECODE_AUTOMERGE_DISARM: 'on'
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: specode ci --no-llm --base "\${BASE_SHA}" || true
      # The automerge_disarm output must show a confirmed state for a
      # same-repository PR; an empty value (a gate that crashed under \`|| true\`)
      # or a failure fails this check instead of merging on a stale reservation.
      # Runs BEFORE the enable step: a failed confirmation aborts the job, so
      # auto-merge is never armed while the reservation state is unknown.
      - name: confirm the stale-reservation disarm
        if: github.event.pull_request.head.repo.full_name == github.repository
        env:
          DISARM: \${{ steps.gate.outputs.automerge_disarm }}
        run: |
          case "\${DISARM}" in
            disarmed|unarmed|head_moved|fresh) exit 0 ;;
            *) echo "auto-merge disarm was not confirmed: \${DISARM:-no output}" >&2; exit 1 ;;
          esac
      # --match-head-commit: GitHub refuses the request unless the PR head is
      # still the commit this run verified. A fork pull request gets a
      # read-only GITHUB_TOKEN, so only a same-repository head arms.
      - name: enable auto-merge when the gate holds
        if: steps.gate.outputs.automerge == 'true' && github.event.pull_request.head.repo.full_name == github.repository
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          GH_REPO: \${{ github.repository }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: gh pr merge "\${PR_NUMBER}" --auto --squash --match-head-commit "\${HEAD_SHA}"
`;
