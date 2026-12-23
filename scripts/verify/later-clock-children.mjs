// Loaded into every node process of the later run (later-clock.ts): the programs a test starts keep the later clock,
// whatever environment the test gives them. A server left on today's date would make correct tests fail.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const clock = { LD_PRELOAD: process.env.LD_PRELOAD, LATER_CLOCK_SECONDS: process.env.LATER_CLOCK_SECONDS };

// spawn, fork, exec and execFile all end here.
const spawn = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const given = (options.envPairs ?? []).filter((pair) => !Object.keys(clock).some((name) => pair.startsWith(`${name}=`)));
  return spawn.call(this, { ...options, envPairs: [...given, ...Object.entries(clock).map(([name, value]) => `${name}=${value}`)] });
};
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const original = childProcess[name];
  childProcess[name] = (...args) => {
    while (args.length > 1 && args.at(-1) === undefined) args.pop();
    const last = args.at(-1);
    const options = typeof last === "object" && last !== null && !Array.isArray(last) ? args.pop() : {};
    return original(...args, { ...options, env: { ...(options.env ?? process.env), ...clock } });
  };
}
syncBuiltinESMExports();
