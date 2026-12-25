import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadMigrationInventory, validateAppliedMigrations } from "../../migrations/inventory.ts";
import { scratch, write } from "./helpers.ts";
import { ROOT } from "../lib.ts";

function fixture() {
  const root = scratch(),
    text = "SELECT 1;";
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "database/migration-inventory.json"), "utf8")) as {
    legacy: { name: string; sha256: string }[];
    migrations: { name: string; module?: string; dependsOn: string[] }[];
  };
  for (const entry of manifest.legacy)
    write(root, { [`database/migrations/${entry.name}`]: readFileSync(path.join(ROOT, "database/migrations", entry.name), "utf8") });
  // Synthetic topology starts from the fixed legacy baseline; each test registers its own modules.
  manifest.migrations = [];
  const save = () => write(root, { "database/migration-inventory.json": JSON.stringify(manifest) });
  const add = (name: string, dependsOn: string[] = [], module?: string) => {
    manifest.migrations.push({ name, dependsOn, ...(module ? { module } : {}) });
    write(root, { [name.startsWith("modules/") ? name : `database/migrations/${name}`]: text });
    save();
  };
  save();
  return { root, manifest, save, add };
}

test("all 30 frozen originals keep their identities and hashes; applied history fails closed", () => {
  const inventory = loadMigrationInventory(ROOT),
    entries = inventory.filter((entry) => entry.module === null);
  // The same date in two names, or a module that says the wrong schema, is already refused while it is read.
  assert.ok(inventory.length - entries.length > 80);
  assert.equal(entries.length, 30);
  assert.equal(entries[0]!.name, "0001_core.sql");
  assert.equal(entries.at(-1)!.name, "0038_publication_source_excerpt.sql");
  assert.ok(entries.every((entry) => entry.module === null && entry.schemas.join() === "public"));
  const first = entries[0]!;
  validateAppliedMigrations(entries, [{ name: first.name, sha256: null }]);
  validateAppliedMigrations(entries, [{ name: first.name, sha256: first.sha256 }]);
  assert.throws(
    () =>
      validateAppliedMigrations(entries, [
        { name: first.name, sha256: null },
        { name: first.name, sha256: null },
      ]),
    /Duplicate applied/,
  );
  assert.throws(() => validateAppliedMigrations(entries, [{ name: "foreign.sql", sha256: null }]), /Unknown applied/);
  assert.throws(() => validateAppliedMigrations(entries, [{ name: first.name, sha256: "0".repeat(64) }]), /Applied migration hash/);
});

test("module discovery orders dependencies before timestamps and paths, with canonical schemas", () => {
  const f = fixture(),
    later = "sources/202610041000_base.sql",
    earlier = "ai-gateway/202610040900_cost.sql";
  f.add(earlier, [later]);
  f.add(later);
  f.add("platform/identity/202610041000_audit.sql");
  const entries = loadMigrationInventory(f.root);
  assert.deepEqual(
    entries.slice(30).map((entry) => entry.name),
    ["platform/identity/202610041000_audit.sql", later, earlier],
  );
  assert.deepEqual(entries.at(-1)!.schemas, ["ai"]);
  assert.deepEqual(entries[30]!.schemas, ["identity", "audit"]);
});

test("extension migrations share ordering, approved schemas and applied hashes with engine migrations", () => {
  const f = fixture(),
    base = "sources/202610041000_base.sql",
    metals = "modules/metals/migrations/202610040900_prices.sql",
    policy = "modules/policy/migrations/202610040800_policy.sql";
  f.add(policy, [metals]);
  f.add(metals, [base], "publication");
  f.add(base);
  const entries = loadMigrationInventory(f.root);
  assert.deepEqual(
    entries.slice(30).map(({ name, module, schemas }) => ({ name, module, schemas })),
    [
      { name: base, module: "sources", schemas: ["sources"] },
      { name: metals, module: "publication", schemas: ["publication"] },
      { name: policy, module: "policy", schemas: ["policy"] },
    ],
  );
  validateAppliedMigrations(entries, [{ name: metals, sha256: entries[31]!.sha256 }]);
  assert.throws(() => validateAppliedMigrations(entries, [{ name: metals, sha256: "0".repeat(64) }]), /Applied migration hash/);
});

type InvalidCase = [(f: ReturnType<typeof fixture>) => void, RegExp];
test("changed, missing, unregistered, escaped and cyclic inputs cannot become a valid inventory", () => {
  const cases: InvalidCase[] = [
    [
      (f) => {
        write(f.root, { "database/migrations/0001_core.sql": "SELECT 2;" });
        f.manifest.legacy[0]!.sha256 = createHash("sha256").update("SELECT 2;").digest("hex");
        f.save();
      },
      /Historical manifest identity/,
    ],
    [(f) => write(f.root, { "database/migrations/0001_core.sql": "SELECT 2;" }), /Historical migration hash/],
    [(f) => rmSync(path.join(f.root, "database/migrations/0001_core.sql")), /Missing migration/],
    [(f) => write(f.root, { "database/migrations/0002_new.sql": "SELECT 2;" }), /Unregistered/],
    [
      (f) => {
        f.manifest.legacy.push(f.manifest.legacy[0]!);
        f.save();
      },
      /Duplicate migration identity/,
    ],
    [(f) => f.add("unknown/202610041000_new.sql"), /Unknown module/],
    [(f) => f.add("modules/metals/migrations/202610041000_new.sql", [], "unknown"), /Unknown module/],
    [(f) => f.add("sources/202610041000_new.sql", [], "publication"), /noncanonical/],
    [(f) => write(f.root, { "modules/policy/migrations/202610041000_hidden.sql": "SELECT 1;" }), /Unregistered/],
    [
      (f) => {
        f.add("policy/202610041000_duplicate.sql");
        f.add("modules/policy/migrations/202610041000_duplicate.sql");
      },
      /Duplicate migration filename/,
    ],
    [
      (f) => {
        f.manifest.migrations.push({ name: "../escape.sql", dependsOn: [] });
        f.save();
      },
      /noncanonical/,
    ],
    [(f) => f.add("sources/202602300000_bad_date.sql"), /Invalid UTC/],
    [(f) => f.add("sources/202610041000_new.sql", ["sources/202610031000_missing.sql"]), /Missing dependency/],
    [
      (f) => {
        f.add("sources/202610041000_a.sql", ["sources/202610041001_b.sql"]);
        f.add("sources/202610041001_b.sql", ["sources/202610041000_a.sql"]);
      },
      /cycle/,
    ],
    [
      (f) => {
        symlinkSync(path.join(f.root, "database/migrations/0001_core.sql"), path.join(f.root, "database/migrations/escape.sql"));
      },
      /symlink/,
    ],
    ...["database", "database/migrations", "database/migrations/sources"].map(
      (name): InvalidCase => [
        (f) => {
          rmSync(path.join(f.root, name), { recursive: true, force: true });
          symlinkSync(path.join(ROOT, "database"), path.join(f.root, name));
        },
        /symlink/,
      ],
    ),
    ...["modules", "modules/policy", "modules/policy/migrations", "modules/policy/migrations/202610041000_new.sql"].map(
      (name): InvalidCase => [
        (f) => {
          f.add("modules/policy/migrations/202610041000_new.sql");
          rmSync(path.join(f.root, name), { recursive: true });
          symlinkSync(path.join(ROOT, "database"), path.join(f.root, name));
        },
        /symlink/,
      ],
    ),
  ];
  for (const [mutate, expected] of cases) {
    const f = fixture();
    mutate(f);
    assert.throws(() => loadMigrationInventory(f.root), expected);
  }
});
