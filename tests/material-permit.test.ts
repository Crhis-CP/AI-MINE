import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { sha256 } from "@amp/backend/lib/ids";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { createMaterialPermit, sourcePermissionVersions, type MaterialSnapshot } from "../packages/backend/src/providers/material-permit.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

const root = await initializeDb("test");
after(closeDb);
const target = (name: string) => ({ modelKey: `registered:${name}`, configurationHash: sha256(name) });

async function material() {
  const id = `material-permit-${tag()}`,
    url = `https://source.invalid/${id}`;
  await sql`INSERT INTO sources(id,name,kind,lane,enabled) VALUES(${id},${id},'external','news',false)`;
  await grantDateFixture(id, [url]);
  const snapshot: MaterialSnapshot = {
    inputFingerprint: sha256("actual prepared request"),
    manifest: {
      schema_version: 1,
      kind: "source_materials",
      lane: "news",
      materials: [
        { source_id: id, material_id: id, revision: 1, content_hash: sha256("stored bytes"), resource: { url, document_type: null, attachment: false } },
      ],
      upstream_artifacts: [],
    },
  };
  const live = structuredClone(snapshot);
  const change = async (edit: (policy: NonNullable<Awaited<ReturnType<typeof readCurrentSourcePolicy>>>) => object) => {
    const policy = (await readCurrentSourcePolicy(id))!;
    await saveSourcePolicy(id, { expectedVersion: policy.permission_version, policy: { ...policy, ...edit(policy) }, reason: "Synthetic edit" }, "test");
  };
  return { id, snapshot, live, change, current: async () => structuredClone(live) };
}

test("a permit is bound to its supplier, and asked again before each send and on the answer", async () => {
  const f = await material();
  const port = createMaterialPermit({ root, snapshot: f.snapshot, current: f.current });
  const a = await port.authorize(target("a")),
    b = await port.authorize(target("b"));
  assert.notEqual(a.inputFingerprint, b.inputFingerprint);
  await a.beforeRequest();
  await b.afterResponse();
  f.live.inputFingerprint = sha256("changed prepared request");
  await assert.rejects(a.beforeRequest(), /材料版本已变化/);
  f.live.inputFingerprint = f.snapshot.inputFingerprint;
  await f.change((policy) => ({ permissions: { ...policy.permissions, external_model: "deny" } }));
  await assert.rejects(b.beforeRequest(), /许可未通过：version_changed/);
  await assert.rejects(a.afterResponse(), /许可未通过：version_changed/);
  await assert.rejects(port.authorize(target("c")), /许可未通过：purpose_denied/);
});

test("any edit of the permission refuses a call prepared before it, even one that still allows it", async () => {
  const f = await material();
  const permissionVersions = await sourcePermissionVersions(f.snapshot.manifest);
  assert.deepEqual(permissionVersions, { [f.id]: 1 });
  const port = createMaterialPermit({ root, snapshot: f.snapshot, current: f.current, permissionVersions });
  await port.authorize(target("a"));
  await f.change(() => ({ licence_label_zh: "同样允许，只改了说明" }));
  await assert.rejects(port.authorize(target("a")), /version_changed/);
  await createMaterialPermit({ root, snapshot: f.snapshot, current: f.current }).authorize(target("a"));
});

test("a changed revision, an address outside the permission, another lane and a missing permission are refused", async () => {
  const f = await material();
  const [stored] = f.snapshot.manifest.materials;
  const permit = await createMaterialPermit({ root, snapshot: f.snapshot, current: f.current }).authorize(target("a"));
  f.live.manifest.materials[0]!.revision = 2;
  await assert.rejects(permit.beforeRequest(), /材料版本已变化/);
  f.live.manifest.materials[0]!.revision = 1;
  const elsewhere = structuredClone(f.snapshot);
  elsewhere.manifest.materials.push({ ...stored!, resource: { ...stored!.resource, url: "https://other.invalid/quoted" } });
  await assert.rejects(createMaterialPermit({ root, snapshot: elsewhere, current: async () => elsewhere }).authorize(target("a")), /resource_mismatch/);
  await sql`UPDATE sources SET lane='policy' WHERE id=${f.id}`;
  await assert.rejects(permit.afterResponse(), /lane_mismatch/);
  const unknown = structuredClone(f.snapshot);
  unknown.manifest.materials[0]!.source_id = "never_granted";
  await assert.rejects(createMaterialPermit({ root, snapshot: unknown, current: async () => unknown }).authorize(target("a")), /许可记录缺失/);
});

test("a stopping worker sends nothing new but may finish the answer it has paid for; a closed database ends both", async () => {
  const f = await material(),
    stop = new AbortController(),
    lifetime = new AbortController();
  const permit = await createMaterialPermit({ root: lifetime.signal, stopBeforeSend: stop.signal, snapshot: f.snapshot, current: f.current }).authorize(
    target("a"),
  );
  stop.abort();
  await assert.rejects(permit.beforeRequest(), /stopping/);
  await permit.afterResponse();
  lifetime.abort();
  await assert.rejects(permit.afterResponse(), /已经停止/);
});
