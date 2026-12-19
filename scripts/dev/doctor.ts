// Local preflight. Only --check starts a test run. Keep this usable before npm ci.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import { availableParallelism, constants, getPriority, loadavg, setPriority, totalmem } from "node:os";
import { join } from "node:path";
import { git, ROOT, tryGit } from "../verify/lib.ts";

const GiB = 2 ** 30;

// A conservative budget for simultaneous builds, test suites or browser sessions, not threads inside one tool.
export function heavyJobs(diskGiB: number, availableGiB: number, cores: number, load: number) {
  if (diskGiB < 8 || availableGiB < 1) return 0;
  if (diskGiB < 30 || availableGiB < 5 || cores < 4 || load >= cores * 0.7) return 1;
  return 2;
}

// The repository verifier launches many browser processes when a web build is already present.
export function parallelWebRisk(hasBuild: boolean, jobs: number, ramGiB: number) {
  return hasBuild && (jobs < 2 || ramGiB <= 16);
}

export function npmCheckArgs(pin: string, installed: string) {
  if (!/^npm@\d+\.\d+\.\d+$/.test(pin)) throw new Error("请检查 package.json 中锁定的 npm 版本。");
  const prefix = pin === `npm@${installed}` ? [] : ["exec", "--offline", "--yes", "--package", pin, "--", "npm"];
  return [...prefix, "run", "check"];
}

// The existing quick check skips its path guard if no common base or policy is available.
export function checkBase(requested?: string) {
  const ref = requested || (tryGit(["rev-parse", "--verify", "-q", "origin/main"]) ? "origin/main" : "main");
  const head = tryGit(["rev-parse", "--verify", "-q", "--end-of-options", `${ref}^{commit}`]);
  const base = head && tryGit(["merge-base", head, "HEAD"]);
  return base && tryGit(["show", `${base}:lanes.yaml`]) ? head : null;
}

function main(args: string[]) {
  if (args.length > 1 || (args.length && args[0] !== "--check")) {
    console.error("用法：node scripts/dev/doctor.ts [--check]");
    return 2;
  }
  // Refuse redirected repositories before Git status and the sanitized check can see different trees.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_REPLACE_REF_BASE"]) {
    if (process.env[key]) {
      console.error(`${key} 已设置，无法确认正在检查同一个工作区。`);
      return 2;
    }
  }
  const { bavail, bsize } = statfsSync(ROOT);
  const disk = (bavail * bsize) / GiB;
  const memory = process.availableMemory() / GiB;
  const cores = availableParallelism();
  const load = loadavg()[0];
  const jobs = heavyJobs(disk, memory, cores, load);
  console.log(
    `${process.platform}/${process.arch} · ${cores} 核 · 1 分钟负载 ${load.toFixed(1)} · 内存 ${(totalmem() / GiB).toFixed(1)} GiB，可用估计 ${memory.toFixed(1)} GiB · 盘余 ${disk.toFixed(1)} GiB`,
  );
  const changes = git(["status", "--porcelain=v1", "-z", "--no-renames"]).split("\0").filter(Boolean);
  console.log(`Git ${git(["rev-parse", "--short", "HEAD"])} · ${changes.length} 项本地变动（含未跟踪项），请保留已有工作。`);
  const env: NodeJS.ProcessEnv = { npm_config_offline: "true", npm_config_update_notifier: "false", npm_config_userconfig: "/dev/null" };
  for (const key of ["PATH", "HOME", "USER", "LANG", "TMPDIR", "npm_config_cache", "E2E_BROWSER_PATH", "PLAYWRIGHT_BROWSERS_PATH", "VERIFY_TASK"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const npm = spawnSync("npm", ["--version"], { cwd: ROOT, env, encoding: "utf8", timeout: 10000 });
  if (npm.status !== 0) {
    console.error("无法运行 npm，请先检查本机工具路径。");
    return 1;
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const version = npm.stdout.trim();
  const check = npmCheckArgs(pkg.packageManager, version);
  console.log(`Node ${process.versions.node}（项目要求 ${pkg.engines.node}） · npm ${version}（项目指定 ${pkg.packageManager}）`);
  if (check[0] === "exec") console.log("检查时将从本机离线缓存调用项目指定的 npm，缓存缺失时会报错。");
  if (!jobs) {
    console.error("暂缓重任务。请等到可用内存至少 1 GiB、磁盘余量至少 8 GiB 后再检查。");
    return 1;
  }
  console.log(`重任务建议上限 ${jobs} 个，检查按顺序执行。`);
  // An old checkout can still have tsc on disk while individual workspaces lack required packages.
  const dependencies = spawnSync("npm", ["ls", "--workspaces", "--include-workspace-root", "--depth=0", "--offline"], {
    cwd: ROOT,
    env,
    stdio: "ignore",
    timeout: 30000,
  });
  if (dependencies.status !== 0 || !existsSync(join(ROOT, "node_modules/.bin/tsc"))) {
    console.error("未能确认各工作区的直接依赖或本地编译器。先核对 npm ls，再按锁文件在独立目录还原并复检。");
    return 1;
  }
  console.log("各工作区的直接依赖检查通过。");
  if (!args.length) return 0;
  const baseline = checkBase(process.env.VERIFY_BASE);
  if (!baseline) {
    console.error("无法核实检查基线或路径保护规则，请先确认分支与主线的共同版本。");
    return 1;
  }
  env.VERIFY_BASE = baseline;
  if (parallelWebRisk(existsSync(join(ROOT, "apps/web/build")), jobs, totalmem() / GiB)) {
    console.error("已有网页构建，原检查会并行启动多个浏览器。按 Agent.md 在同版干净副本中先做检查，再构建并串行跑全部网页测试。");
    return 1;
  }
  // Lower the priority of this check and its children only.
  if (jobs === 1 && getPriority() < constants.priority.PRIORITY_BELOW_NORMAL) setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
  for (const [command, ...argv] of [
    [process.execPath, "--test", "tests/dev-doctor.test.ts"],
    ["npm", ...check],
  ]) {
    const result = spawnSync(command, argv, { cwd: ROOT, env, stdio: "inherit" });
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
