// toolchain: a second lockfile, a loose package manager pin, the missing release delay, a mutable image install, an
// unpinned base image and a second workflow file are each stopped; so is every way the verify workflow can
// leave its shape (TASK-0015: 13 rules, at least one case each).
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: GitHub Actions expressions (${{ … }}) are plain text in these fixtures
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../lib.ts";
import { checkToolchain, REVOKE_WORKFLOW, WORKFLOW, workflowProblems } from "../toolchain.ts";
import { scratch, write } from "./helpers.ts";

const DIGEST = `sha256:${"a".repeat(64)}`;
const good: Record<string, string> = {
  "package.json": JSON.stringify({ packageManager: "npm@11.19.0", engines: { node: ">=24.11" }, workspaces: ["apps/*"] }),
  "package-lock.json": '{"lockfileVersion":3}\n',
  ".npmrc": "min-release-age=1\nignore-scripts=true\n",
  Dockerfile: `# npm install is not used (comment)\nFROM node:24.21.0-trixie-slim@${DIGEST} AS base\nARG NPM_REGISTRY=\nFROM base\nRUN npm ci && npm run build && npm prune --omit=dev\n`,
  "docker-compose.yml": `services:\n  app:\n    build: .\n    image: amp-app\n  db:\n    image: postgres:17.11-alpine@${DIGEST}\n`,
};

function problemsWith(changes: Record<string, string>): string[] {
  const dir = scratch();
  const files = { ...good, ...changes };
  write(dir, files);
  return checkToolchain(dir, Object.keys(files));
}

test("the expected setup passes", () => {
  assert.deepEqual(problemsWith({}), []);
});

test("only the local reader preview may use the digest supplied by its launcher", () => {
  const path = "deploy/preview/compose.yml";
  const image = `sha256:\${PREVIEW_IMAGE_HEX:?verified local image required}`;
  const compose = "services:\n  reader:\n    pull_policy: never\n    image: " + image + "\n";
  assert.deepEqual(problemsWith({ [path]: compose }), []);
  for (const changed of [compose.replace(image, "reader:latest"), compose.replace("never", "missing"), compose + "    build: .\n"]) {
    assert.equal(problemsWith({ [path]: changed }).length, 1);
  }
  for (const other of ["docker-compose.yml", "deploy/compose.yml"]) assert.equal(problemsWith({ [other]: compose }).length, 1);
});

test("each violation is reported", () => {
  const problems = problemsWith({
    "package.json": JSON.stringify({ packageManager: "npm@^11", engines: { node: ">=24.11" } }),
    "pnpm-lock.yaml": "{}",
    ".npmrc": "min-release-age=0\nignore-scripts=false\n",
    Dockerfile: "FROM node:24-slim\nRUN npm install --omit=dev\n",
    "docker-compose.yml": "services:\n  db:\n    image: postgres:17-alpine\n",
    ".github/workflows/ci.yml": "on: push\n",
  });
  const expect = [
    'package.json: packageManager must pin an exact npm version (got "npm@^11")',
    "package.json: explicit workspaces are required",
    "pnpm-lock.yaml: only package-lock.json is allowed (one root npm lockfile)",
    ".github/workflows/ci.yml: the only workflows are .github/workflows/verify.yml, which runs make verify (ADR-0017; TASK-0015), and .github/workflows/release-revoke.yml; move this file out of .github/workflows",
    ".npmrc: min-release-age must be at least 1 day",
    ".npmrc: ignore-scripts must be true",
    "Dockerfile: keep the NPM_REGISTRY build argument",
    "Dockerfile: install dependencies with npm ci",
    "Dockerfile: prune development dependencies after the build",
    "Dockerfile: mutable dependency install is not allowed: RUN npm install --omit=dev",
    "Dockerfile: base image must name a patch version and its sha256 digest: node:24-slim",
    "docker-compose.yml: service db: image must name a patch version and its sha256 digest: postgres:17-alpine",
  ];
  assert.deepEqual(problems.sort(), expect.sort());
});

// A compliant verify workflow, written here rather than read from the repository: the tests must not assert
// that a CI workflow exists (rules file 8.1). "${{" stays a plain string, never a template literal.
const SHA_CHECKOUT = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const SHA_SETUP_NODE = "820762786026740c76f36085b0efc47a31fe5020";
const HEAD = "${{ github.event.pull_request.head.sha || github.sha }}";
const WORKFLOW_TEXT = [
  "name: make verify (GitHub Actions)",
  "on:",
  "  pull_request:",
  "    types: [opened, synchronize, reopened, edited]",
  "  push:",
  "    branches: [main]",
  "  workflow_dispatch:",
  "    inputs:",
  "      task:",
  "        required: false",
  "        type: string",
  "permissions:",
  "  contents: read",
  "concurrency:",
  "  group: verify-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.sha }}",
  "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
  "jobs:",
  "  make-verify:",
  "    if: github.event.repository.visibility == 'public'",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 45",
  "    env:",
  "      VERIFY_EXECUTOR_ID: github-actions",
  "    steps:",
  `      - uses: actions/checkout@${SHA_CHECKOUT}`,
  "        with:",
  `          ref: ${HEAD}`,
  "          fetch-depth: 0",
  "          persist-credentials: false",
  `      - uses: actions/setup-node@${SHA_SETUP_NODE}`,
  "        with:",
  "          node-version: 24",
  "      - run: node scripts/verify/ci-db.ts",
  "      - run: node scripts/verify/pr-task.ts",
  "      - name: make verify",
  "        env:",
  `          HEAD_SHA: ${HEAD}`,
  '        run: make verify SHA="$HEAD_SHA"',
  "",
].join("\n");

/** The workflow with one exact piece of text replaced; fails loudly if the piece is not there. */
function edit(from: string, to: string): string {
  assert.ok(WORKFLOW_TEXT.includes(from), `fixture has no ${JSON.stringify(from)}`);
  return WORKFLOW_TEXT.replace(from, to);
}
const job = (what: string) => `${WORKFLOW}: job make-verify: ${what}`;
const STEP_SLOTS = "      - run: node scripts/verify/ci-db.ts\n";
const GROUP_PROBLEM = `${WORKFLOW}: the concurrency group must be verify-\${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.sha }}, so a run pushed to main is never replaced`;
const VERIFY_PROBLEM = `${WORKFLOW}: no step runs make verify SHA="$HEAD_SHA" alone and unconditionally (the workflow is an executor of make verify and nothing else)`;

test("the verify workflow in its shape passes, and so does a repository without one", () => {
  assert.deepEqual(workflowProblems(WORKFLOW, WORKFLOW_TEXT), []);
  assert.deepEqual(problemsWith({ [WORKFLOW]: WORKFLOW_TEXT }), []);
  assert.deepEqual(problemsWith({}), []);
});

test("release upload follows successful verify and cannot upload arbitrary or overwritten files", () => {
  const upload = [
    `      - uses: actions/upload-artifact@${SHA_CHECKOUT}`,
    "        with:",
    "          path: |",
    ...["source.tar.gz", "image.tar.gz", "verify-receipt.json", "release-manifest.json"].map((name) => `            .verify/release/${name}`),
    "          if-no-files-found: error",
    "          retention-days: 7",
    "          overwrite: false",
    "",
  ].join("\n");
  assert.deepEqual(workflowProblems(WORKFLOW, WORKFLOW_TEXT + upload), []);
  for (const changed of [
    upload.replace(".verify/release/source.tar.gz", ".verify/**"),
    upload.replace("with:", "if: always()\n        with:"),
    upload.replace("overwrite: false", "overwrite: true"),
  ])
    assert.equal(workflowProblems(WORKFLOW, WORKFLOW_TEXT + changed).length, 1);
  assert.equal(workflowProblems(WORKFLOW, edit(STEP_SLOTS, upload + STEP_SLOTS)).length, 1);
});

test("each of the 13 workflow rules stops its violations", () => {
  const postgres = `postgres:17.11-alpine@${DIGEST}`; // pinned, and still not allowed: the image lives in compose
  const cases: Array<[rule: number, what: string, text: string, problem: string]> = [
    [
      2,
      "pull_request_target",
      edit("on:\n", "on:\n  pull_request_target:\n"),
      `${WORKFLOW}: trigger pull_request_target is not allowed (only pull_request, push to main and workflow_dispatch)`,
    ],
    [
      2,
      "a schedule",
      edit("on:\n", "on:\n  schedule:\n    - cron: '0 3 * * *'\n"),
      `${WORKFLOW}: trigger schedule is not allowed (only pull_request, push to main and workflow_dispatch)`,
    ],
    [
      2,
      "pull_request type labeled",
      edit("edited]", "edited, labeled]"),
      `${WORKFLOW}: pull_request may only list types opened, synchronize, reopened and edited`,
    ],
    [
      2,
      "a push to another branch",
      edit("branches: [main]", "branches: [main, release]"),
      `${WORKFLOW}: push may trigger it only for main (on.push.branches: [main], nothing else)`,
    ],
    [
      3,
      "a run pushed to main may be cancelled",
      edit("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "cancel-in-progress: true"),
      `${WORKFLOW}: cancel-in-progress may cancel a run pushed to main; use \${{ github.event_name == 'pull_request' }}`,
    ],
    [3, "pushes to main share a group", edit("|| github.sha }}", "|| github.ref }}"), GROUP_PROBLEM],
    [4, "write permission", edit("contents: read", "contents: write"), `${WORKFLOW}: permissions must be exactly { contents: read }`],
    [
      4,
      "the job sets its own permissions",
      edit("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    permissions:\n      contents: read\n"),
      job("permissions are set once, for the whole workflow"),
    ],
    [
      5,
      "a GitHub action off the list",
      edit(STEP_SLOTS, `      - uses: actions/cache@${SHA_CHECKOUT}\n${STEP_SLOTS}`),
      job(`step 3: actions/cache@${SHA_CHECKOUT}: only actions/checkout, actions/setup-node and actions/upload-artifact, pinned to a full commit SHA`),
    ],
    [
      5,
      "a third-party action",
      edit(STEP_SLOTS, `      - uses: some-org/setup-tools@${SHA_CHECKOUT}\n${STEP_SLOTS}`),
      job(`step 3: some-org/setup-tools@${SHA_CHECKOUT}: only actions/checkout, actions/setup-node and actions/upload-artifact, pinned to a full commit SHA`),
    ],
    [
      5,
      "an action by tag",
      edit(`actions/setup-node@${SHA_SETUP_NODE}`, "actions/setup-node@v7"),
      job("step 2: actions/setup-node@v7: only actions/checkout, actions/setup-node and actions/upload-artifact, pinned to a full commit SHA"),
    ],
    [
      5,
      "a reusable workflow",
      edit("    timeout-minutes: 45\n", `    timeout-minutes: 45\n    uses: some-org/workflows/.github/workflows/ci.yml@${SHA_CHECKOUT}\n`),
      job("uses a reusable workflow; only steps of this file may run"),
    ],
    [6, "checkout keeps credentials", edit("          persist-credentials: false\n", ""), job("step 1: actions/checkout must set persist-credentials: false")],
    [
      7,
      "a secret",
      edit("      VERIFY_EXECUTOR_ID: github-actions\n", "      VERIFY_EXECUTOR_ID: github-actions\n      NPM_TOKEN: ${{ secrets.NPM_TOKEN }}\n"),
      `${WORKFLOW}: reads secrets; the verify workflow has none`,
    ],
    [
      7,
      "the token passed on",
      edit("      VERIFY_EXECUTOR_ID: github-actions\n", "      VERIFY_EXECUTOR_ID: github-actions\n      GH_TOKEN: ${{ github.token }}\n"),
      `${WORKFLOW}: passes the GitHub token on; the verify workflow needs none`,
    ],
    [
      8,
      "${{ }} inside run",
      edit("      - run: node scripts/verify/pr-task.ts\n", "      - run: node scripts/verify/pr-task.ts ${{ github.event.pull_request.title }}\n"),
      job("step 4: ${{ … }} inside run; pass the value through env"),
    ],
    [
      9,
      "continue-on-error",
      edit('        run: make verify SHA="$HEAD_SHA"\n', '        run: make verify SHA="$HEAD_SHA"\n        continue-on-error: true\n'),
      job("step 5: continue-on-error is not allowed"),
    ],
    [
      9,
      "a deployment environment",
      edit("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    environment: production\n"),
      job("a deployment environment is not allowed"),
    ],
    [10, "no time limit", edit("    timeout-minutes: 45\n", ""), job("needs timeout-minutes")],
    [
      10,
      "a self-hosted runner",
      edit("runs-on: ubuntu-24.04", "runs-on: [self-hosted, linux]"),
      job('runs-on must be a GitHub-hosted Ubuntu image with its version (e.g. ubuntu-24.04), not ["self-hosted","linux"]'),
    ],
    [
      10,
      "ubuntu-latest",
      edit("runs-on: ubuntu-24.04", "runs-on: ubuntu-latest"),
      job('runs-on must be a GitHub-hosted Ubuntu image with its version (e.g. ubuntu-24.04), not "ubuntu-latest"'),
    ],
    [
      11,
      "no public-repository condition",
      edit("    if: github.event.repository.visibility == 'public'\n", ""),
      job("needs the condition if: github.event.repository.visibility == 'public' (Actions is free for public repositories only)"),
    ],
    [
      12,
      "a service container",
      edit("    timeout-minutes: 45\n", `    timeout-minutes: 45\n    services:\n      postgres:\n        image: ${postgres}\n`),
      job("service containers are not allowed; scripts/verify/ci-db.ts starts the database from docker-compose.yml's image"),
    ],
    [
      12,
      "a job container",
      edit("    timeout-minutes: 45\n", `    timeout-minutes: 45\n    container: node:24.21.0-trixie-slim@${DIGEST}\n`),
      job("a job container is not allowed"),
    ],
    [
      12,
      "no step starts the database",
      edit(STEP_SLOTS, ""),
      `${WORKFLOW}: no step runs node scripts/verify/ci-db.ts (the database image comes from docker-compose.yml)`,
    ],
    [13, "no step runs make verify", edit('run: make verify SHA="$HEAD_SHA"', "run: make check"), VERIFY_PROBLEM],
  ];
  for (const [rule, what, text, problem] of cases) {
    assert.deepEqual(workflowProblems(WORKFLOW, text), [problem], `rule ${rule}: ${what}`);
  }
  // Rule 1, through the stage itself: any other file under .github/workflows.
  assert.deepEqual(problemsWith({ [WORKFLOW]: WORKFLOW_TEXT, ".github/workflows/nightly.yml": "on: push\n" }), [
    ".github/workflows/nightly.yml: the only workflows are .github/workflows/verify.yml, which runs make verify (ADR-0017; TASK-0015), and .github/workflows/release-revoke.yml; move this file out of .github/workflows",
  ]);
  assert.equal(cases.length + 1, 27);
  assert.deepEqual(
    [...new Set(cases.map(([rule]) => rule)), 1].sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  );
});

test("rules 3, 7 and 13 hold however the workflow is written", () => {
  const SECRETS = `${WORKFLOW}: reads secrets; the verify workflow has none`;
  const TOKEN = `${WORKFLOW}: passes the GitHub token on; the verify workflow needs none`;
  const env = (value: string) => edit("      VERIFY_EXECUTOR_ID: github-actions\n", `      VERIFY_EXECUTOR_ID: github-actions\n      VALUE: ${value}\n`);
  const cases: Array<[rule: number, what: string, text: string, problem: string]> = [
    // GitHub reads an expression up to the first }} outside a '…' literal, so a } inside one does not end it.
    [7, "a secret inside format()", env("${{ format('Bearer {0}', secrets.X) }}"), SECRETS],
    [7, "the token inside format()", env("${{ format('{0}', github.token) }}"), TOKEN],
    [7, "the whole github context", env("${{ toJSON(github) }}"), TOKEN],
    [7, "the token by index", env("${{ github['token'] }}"), TOKEN],
    [7, "}} inside a literal", env("${{ format('}}{0}', secrets.X) }}"), SECRETS],
    [7, "an expression over two lines", env("|-\n        ${{ format('{0}',\n        secrets.X) }}"), SECRETS],
    [7, "names in another case", env("${{ GitHub.Token }}"), TOKEN],
    [7, "spaces around the dot", env("${{ github . token }}"), TOKEN],
    [
      3,
      "a group that names github.sha and still puts every push in one",
      edit("github.event_name == 'pull_request' && github.event.pull_request.number || github.sha", "github.event_name == 'push' && 'main' || github.sha"),
      GROUP_PROBLEM,
    ],
    [13, "make verify whose failure is masked", edit('run: make verify SHA="$HEAD_SHA"', 'run: make verify SHA="$HEAD_SHA" || true'), VERIFY_PROBLEM],
    [
      13,
      "make verify under a condition",
      edit('        run: make verify SHA="$HEAD_SHA"\n', '        if: false\n        run: make verify SHA="$HEAD_SHA"\n'),
      VERIFY_PROBLEM,
    ],
  ];
  for (const [rule, what, text, problem] of cases) {
    assert.deepEqual(workflowProblems(WORKFLOW, text), [problem], `rule ${rule}: ${what}`);
  }
  // A literal is text: secrets and github named inside one are not read.
  assert.deepEqual(workflowProblems(WORKFLOW, env("${{ format('no secrets, no github token {0}', github.sha) }}")), []);
});

// Rule 14 (TASK-0760, TASK-0771): job publish-image, in its one shape, may write packages and hand the token to the publish script.
const SHA_DOWNLOAD = "9000827ccba6bdab643e8b6fd33ac0654aef8333";
const PUBLISH_STEP = 'python3 -B deploy/registry_publish.py publish --directory .verify/release --sha "$HEAD_SHA" --output .verify/registry';
const PUBLISH_JOB = [
  "  publish-image:",
  "    needs: make-verify",
  "    if: github.event.repository.visibility == 'public' && github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/main'",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 30",
  "    concurrency:",
  "      group: registry-publish",
  "      cancel-in-progress: false",
  "    permissions:",
  "      contents: read",
  "      packages: write",
  "    steps:",
  `      - uses: actions/checkout@${SHA_CHECKOUT}`,
  "        with:",
  "          ref: ${{ github.sha }}",
  "          persist-credentials: false",
  `      - uses: actions/download-artifact@${SHA_DOWNLOAD}`,
  "        with:",
  "          name: verified-release-${{ github.sha }}-attempt-${{ github.run_attempt }}",
  "          path: .verify/release",
  "      - env:",
  "          HEAD_SHA: ${{ github.sha }}",
  "          REGISTRY_TOKEN: ${{ github.token }}",
  `        run: ${PUBLISH_STEP}`,
  `      - uses: actions/upload-artifact@${SHA_CHECKOUT}`,
  "        with:",
  "          path: |",
  ...["source.tar.gz", "verify-receipt.json", "release-manifest.json", "registry.json"].map((name) => `            .verify/registry/${name}`),
  "          if-no-files-found: error",
  "          retention-days: 7",
  "          overwrite: false",
  "",
].join("\n");
const PUBLISHING = WORKFLOW_TEXT + PUBLISH_JOB;
const publishJob = (what: string) => `${WORKFLOW}: job publish-image: ${what}`;
const PUBLISH_CONDITION_PROBLEM = publishJob(
  "needs the condition if: github.event.repository.visibility == 'public' && github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/main' (a release of main by hand only, never a pull request)",
);
function publishEdit(from: string, to: string): string {
  assert.ok(PUBLISH_JOB.includes(from), `publish fixture has no ${JSON.stringify(from)}`);
  return WORKFLOW_TEXT + PUBLISH_JOB.replace(from, to);
}

test("rule 14: publish-image in its shape passes", () => {
  assert.deepEqual(workflowProblems(WORKFLOW, PUBLISHING), []);
});

test("rule 2: the publish input is a boolean that stays off unless set by hand (TASK-0771)", () => {
  const withInput = (lines: string[]) => PUBLISHING.replace("        type: string\n", `        type: string\n${lines.map((l) => `      ${l}\n`).join("")}`);
  assert.deepEqual(
    workflowProblems(WORKFLOW, withInput(["publish:", "  description: release only", "  required: false", "  type: boolean", "  default: false"])),
    [],
  );
  const BAD = `${WORKFLOW}: workflow_dispatch input publish must be a boolean with default false`;
  assert.deepEqual(workflowProblems(WORKFLOW, withInput(["publish:", "  type: boolean", "  default: true"])), [BAD]);
  assert.deepEqual(workflowProblems(WORKFLOW, withInput(["publish:", "  type: string", "  default: false"])), [BAD]);
  assert.deepEqual(workflowProblems(WORKFLOW, withInput(["publish:", "  type: boolean", "  default: false", "  options: [x]"])), [BAD]);
  assert.deepEqual(workflowProblems(WORKFLOW, withInput(["ref:", "  type: string"])), [
    `${WORKFLOW}: workflow_dispatch may only take the inputs task, publish, basis, review, selection`,
  ]);
});

test("rule 14: publish-image cannot be widened, run on pull requests or pass the token anywhere else", () => {
  const TOKEN = `${WORKFLOW}: passes the GitHub token on; the verify workflow needs none`;
  const ONLY_COMMAND = publishJob(`step 3: the only command in publish-image is ${PUBLISH_STEP}, with env HEAD_SHA and REGISTRY_TOKEN: \${{ github.token }}`);
  const UPLOAD = publishJob(
    "step 4: registry upload must follow the publish step, include only the four registry files, fail on missing files, retain seven days and never overwrite",
  );
  const cases: Array<[what: string, text: string, problems: string[]]> = [
    [
      "it runs on pull requests too",
      publishEdit(" && github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/main'", ""),
      [PUBLISH_CONDITION_PROBLEM],
    ],
    [
      "every push to main publishes again",
      publishEdit("github.event_name == 'workflow_dispatch' && inputs.publish", "github.event_name == 'push'"),
      [PUBLISH_CONDITION_PROBLEM],
    ],
    ["a dispatch publishes without being asked", publishEdit(" && inputs.publish", ""), [PUBLISH_CONDITION_PROBLEM]],
    ...(
      [
        ["it has no concurrency of its own", "    concurrency:\n      group: registry-publish\n      cancel-in-progress: false\n", ""],
        [
          "two releases share the main run's group",
          "group: registry-publish",
          "group: verify-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.sha }}",
        ],
        ["a newer release cancels the running one", "cancel-in-progress: false", "cancel-in-progress: true"],
        ["releases of different commits run side by side", "group: registry-publish", "group: registry-publish-${{ github.sha }}"],
      ] as const
    ).map(([what, from, to]): [string, string, string[]] => [
      what,
      publishEdit(from, to),
      [publishJob("needs concurrency exactly { group: registry-publish, cancel-in-progress: false } (releases run one at a time)")],
    ]),
    ["it does not wait for make-verify", publishEdit("    needs: make-verify\n", ""), [publishJob("must run after make-verify (needs: make-verify)")]],
    [
      "it may write contents",
      publishEdit("      contents: read\n      packages: write", "      contents: write\n      packages: write"),
      [publishJob("permissions must be exactly { contents: read, packages: write }")],
    ],
    [
      "another job asks for packages: write",
      edit("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    permissions:\n      contents: read\n      packages: write\n") + PUBLISH_JOB,
      [job("permissions are set once, for the whole workflow")],
    ],
    ["the publish command is changed", publishEdit(`run: ${PUBLISH_STEP}`, `run: ${PUBLISH_STEP} && curl example.com`), [TOKEN, ONLY_COMMAND, UPLOAD]],
    [
      "another command runs beside the token",
      publishEdit(`      - uses: actions/upload-artifact@`, "      - run: npm ci\n      - uses: actions/upload-artifact@"),
      [ONLY_COMMAND.replace("step 3:", "step 4:")],
    ],
    [
      "another action beside the token",
      publishEdit(`      - uses: actions/upload-artifact@`, `      - uses: actions/setup-node@${SHA_SETUP_NODE}\n      - uses: actions/upload-artifact@`),
      [publishJob("step 4: publish-image may only check out, download the verified artifact, run deploy/registry_publish.py and upload its files")],
    ],
    [
      "the token goes to the make-verify job",
      edit("      VERIFY_EXECUTOR_ID: github-actions\n", "      VERIFY_EXECUTOR_ID: github-actions\n      GH_TOKEN: ${{ github.token }}\n") + PUBLISH_JOB,
      [TOKEN],
    ],
    ["the token under another name", publishEdit("REGISTRY_TOKEN: ${{ github.token }}", "GH_TOKEN: ${{ github.token }}"), [TOKEN, ONLY_COMMAND, UPLOAD]],
    [
      "a secret instead of the token",
      publishEdit("REGISTRY_TOKEN: ${{ github.token }}", "REGISTRY_TOKEN: ${{ secrets.PAT }}"),
      [`${WORKFLOW}: reads secrets; the verify workflow has none`, ONLY_COMMAND, UPLOAD],
    ],
    [
      "the download names another run",
      publishEdit("          path: .verify/release\n", "          path: .verify/release\n          run-id: 1\n"),
      [publishJob("step 2: download only this run's verified-release artifact into .verify/release (name and path, nothing else)")],
    ],
    ["the upload takes more files", publishEdit(".verify/registry/registry.json", ".verify/**"), [UPLOAD]],
    [
      "a step is conditional",
      publishEdit("      - env:\n", "      - if: always()\n        env:\n"),
      [publishJob("step 3: a publish-image step may not be conditional")],
    ],
    [
      "checkout keeps credentials",
      publishEdit("          persist-credentials: false\n", ""),
      [publishJob("step 1: actions/checkout must set persist-credentials: false")],
    ],
    [
      "download-artifact in make-verify",
      edit(STEP_SLOTS, `      - uses: actions/download-artifact@${SHA_DOWNLOAD}\n${STEP_SLOTS}`) + PUBLISH_JOB,
      [
        job(
          `step 3: actions/download-artifact@${SHA_DOWNLOAD}: only actions/checkout, actions/setup-node and actions/upload-artifact, pinned to a full commit SHA`,
        ),
      ],
    ],
  ];
  for (const [what, text, problems] of cases) assert.deepEqual(workflowProblems(WORKFLOW, text), problems, what);
  // The job's own make verify does not count for rule 13.
  assert.deepEqual(
    workflowProblems(
      WORKFLOW,
      edit('run: make verify SHA="$HEAD_SHA"', "run: make check") + PUBLISH_JOB.replace(`run: ${PUBLISH_STEP}`, 'run: make verify SHA="$HEAD_SHA"'),
    ),
    [TOKEN, ONLY_COMMAND, UPLOAD, VERIFY_PROBLEM],
  );
});

test("rule 15: what can put a release in front of the server is compared whole with what was reviewed (TASK-1051)", () => {
  const real = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
  const verify = real(WORKFLOW),
    revoke = real(REVOKE_WORKFLOW);
  assert.deepEqual(workflowProblems(WORKFLOW, verify), []);
  assert.deepEqual(problemsWith({ [REVOKE_WORKFLOW]: `# another comment\n${revoke}` }), []);
  const changed = (text: string, from: string, to: string) => {
    const at = text.lastIndexOf(from);
    assert.notEqual(at, -1, `not in the workflow: ${from}`);
    return text.slice(0, at) + to + text.slice(at + from.length);
  };
  const reviewed = (file: string, what: string) => new RegExp(`^${file}: ${what} is not the reviewed one; .* write [0-9a-f]{64} into REVIEWED$`);
  for (const [job, from, to] of [
    [
      "offer-release",
      "deploy/release_offer.py offer --registry .verify/registry",
      "deploy/release_offer.py offer --registry .verify/registry; curl example.com",
    ],
    ["offer-release", "    needs: rehearse-release\n", "    needs: publish-image\n"],
    ["offer-release", "      id-token: write\n", "      id-token: write\n      actions: write\n"],
    ["rehearse-release", " good back again worker-dies first-install", " good"],
    ["rehearse-release", "    timeout-minutes: 45\n    steps:", "    timeout-minutes: 45\n    permissions:\n      id-token: write\n    steps:"],
    ["watch-release", " && inputs.basis != ''\n", "\n"],
  ]) {
    const problems = workflowProblems(WORKFLOW, changed(verify, from, to));
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0], reviewed(WORKFLOW, `job ${job}`));
  }
  for (const [from, to] of [
    ["  workflow_dispatch:\n", "  push:\n  workflow_dispatch:\n"],
    [" && github.ref == 'refs/heads/main'", ""],
    ["release_offer.py revoke", "release_offer.py offer"],
  ]) {
    const problems = problemsWith({ [REVOKE_WORKFLOW]: changed(revoke, from, to) });
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0], reviewed(REVOKE_WORKFLOW, "this workflow"));
  }
  // The same permission under any other name is refused as before.
  const other = changed(verify, "  offer-release:\n", "  offer-another:\n");
  assert.ok(workflowProblems(WORKFLOW, other).some((problem) => problem.includes("job offer-another: permissions are set once")));
});
