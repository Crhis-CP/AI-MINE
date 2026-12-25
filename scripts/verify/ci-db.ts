// A throwaway PostgreSQL from the very image the site runs (docker-compose.yml, service db), for the checks on GitHub.
// It shares the machine's network and its folder for temporary files, so the image's own pg_dump and pg_restore see the
// same addresses and files as the tests that call them; the machine's own client may be older than the server.
//   node scripts/verify/ci-db.ts      starts it on 127.0.0.1:5432 and puts the two tools on the path of the next steps
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ROOT } from "./lib.ts";

/** The arguments of `docker` for a server that keeps nothing: it need not wait for the disk. */
export function databaseContainer(name: string, port: number, extra: string[] = []): string[] {
  // Read without a package, so that this runs before npm ci.
  const image = /^ {2}db:\n(?: {4}.*\n)*? {4}image: (\S+)$/m.exec(readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8"))?.[1];
  if (!image) throw new Error("docker-compose.yml: service db has no image");
  const machine = ["--network", "host", "--volume", `${tmpdir()}:${tmpdir()}`, "--env", "POSTGRES_HOST_AUTH_METHOD=trust"];
  const settings = { port, listen_addresses: "127.0.0.1", max_connections: 300, fsync: "off", synchronous_commit: "off", full_page_writes: "off" };
  return ["run", "--name", name, ...machine, ...extra, image, "postgres", ...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${value}`])];
}

/** pg_dump and pg_restore of that server, as programs in `directory`. */
export function databaseTools(name: string, directory: string): string {
  mkdirSync(directory, { recursive: true });
  for (const tool of ["pg_dump", "pg_restore"]) {
    const file = path.join(directory, tool);
    writeFileSync(file, `#!/bin/sh\nexec docker exec --interactive --user "$(id -u):$(id -g)" ${name} ${tool} "$@"\n`);
    chmodSync(file, 0o755);
  }
  return directory;
}

if (import.meta.main) {
  const name = "amp-ci-db";
  // The tests copy a database of their own from this one, so it is there from the start.
  const database = new URL(process.env.VERIFY_DATABASE_URL!).pathname.slice(1);
  const started = spawnSync("docker", databaseContainer(name, 5432, ["--detach", "--env", `POSTGRES_DB=${database}`]), { stdio: "inherit" });
  if (started.status !== 0) process.exit(started.status ?? 1);
  // On its first start the image runs a temporary server on the socket only, so an answer over TCP is the real one.
  for (let second = 0; second < 120; second++) {
    if (spawnSync("pg_isready", ["-h", "127.0.0.1", "-p", "5432", "-U", "postgres"]).status === 0) {
      const tools = databaseTools(name, path.join(ROOT, ".verify/pg-tools"));
      if (process.env.GITHUB_PATH) appendFileSync(process.env.GITHUB_PATH, `${tools}\n`);
      console.log(`database ready on 127.0.0.1:5432; its pg_dump and pg_restore are in ${tools}`);
      process.exit(0);
    }
    await sleep(1000);
  }
  spawnSync("docker", ["logs", name], { stdio: "inherit" });
  console.error("the database did not accept connections within 120 s");
  process.exit(1);
}
