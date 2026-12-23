// Offline check of one signed server instruction (TASK-1050).
//
// deploy/auto_update.py runs this inside a container without network, writable disk or privileges, on the application
// image's own Node and the Sigstore library npm carries. It answers one question: were exactly these bytes signed by a
// certificate the pinned Sigstore root vouches for, with a transparency-log entry? It names no accepted identity: the
// certificate's claims are printed as they are and auto_update.py compares each of them for equality.
//
// stdin: {"record": base64, "bundle": base64, "root": base64}. stdout: one JSON line. Exit 0 only for a valid signature.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

interface Asn1 {
  subs?: { value: Buffer }[];
}
interface Certificate {
  subjectAltName?: string;
  extension(oid: string): { valueObj?: Asn1 } | undefined;
}
interface Bundle {
  content: { $case: string };
  verificationMaterial: {
    content:
      | { $case: "certificate"; certificate: { rawBytes: Buffer } }
      | { $case: "x509CertificateChain"; x509CertificateChain: { certificates: { rawBytes: Buffer }[] } }
      | { $case: "publicKey" };
  };
}

// Fulcio's claims from issuer (v2) to visibility: https://github.com/sigstore/fulcio/blob/main/docs/oid-info.md
const CLAIMS = "1.3.6.1.4.1.57264.1.";
const FIRST_CLAIM = 8;
const LAST_CLAIM = 22;

const library = path.join(path.dirname(process.execPath), "../lib/node_modules/npm/node_modules/@sigstore");
const load = createRequire(import.meta.url);

function verify(record: Buffer, bundleJson: unknown, rootJson: unknown) {
  const { bundleFromJSON } = load(path.join(library, "bundle"));
  const { toSignedEntity, toTrustMaterial, Verifier } = load(path.join(library, "verify"));
  const { TrustedRoot } = load(path.join(library, "protobuf-specs"));
  const { X509Certificate } = load(path.join(library, "core"));
  const bundle = bundleFromJSON(bundleJson) as Bundle;
  // An envelope (DSSE) signs its own payload: the library would accept it without ever looking at the record.
  if (bundle.content.$case !== "messageSignature") throw new Error("the signature does not cover the record itself");
  const material = bundle.verificationMaterial.content;
  if (material.$case === "publicKey") throw new Error("signed with a bare key instead of a certificate");
  const raw = material.$case === "certificate" ? material.certificate.rawBytes : material.x509CertificateChain.certificates[0]!.rawBytes;
  new Verifier(toTrustMaterial(TrustedRoot.fromJSON(rootJson)), { ctlogThreshold: 1, tlogThreshold: 1, timestampThreshold: 1 }).verify(
    toSignedEntity(bundle, record),
  );
  const certificate = X509Certificate.parse(raw) as Certificate;
  const claims: Record<string, string> = {};
  for (let claim = FIRST_CLAIM; claim <= LAST_CLAIM; claim++) {
    const value = certificate.extension(CLAIMS + claim)?.valueObj?.subs?.[0]?.value;
    if (value) claims[claim] = value.toString("utf8");
  }
  return { ok: true, sha256: createHash("sha256").update(record).digest("hex"), san: certificate.subjectAltName ?? "", claims };
}

try {
  const input = JSON.parse(readFileSync(0, "utf8")) as Record<"record" | "bundle" | "root", string>;
  const bytes = (name: "record" | "bundle" | "root") => Buffer.from(input[name], "base64");
  console.log(JSON.stringify(verify(bytes("record"), JSON.parse(bytes("bundle").toString("utf8")), JSON.parse(bytes("root").toString("utf8")))));
} catch (error) {
  console.log(JSON.stringify({ ok: false, reason: String((error as { code?: string }).code ?? (error as Error).message).slice(0, 200) }));
  process.exitCode = 1;
}
