// Signs the bytes on standard input as the workflow run it is part of (TASK-1051): a key that exists for this one call,
// a certificate that GitHub's identity token buys from Sigstore, and an entry in the public log. There is no key to
// keep. Needs `id-token: write`. stdout: the bundle as JSON. The library is the one npm carries, as in verify-release.ts.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const library = path.join(path.dirname(process.execPath), "../lib/node_modules/npm/node_modules/@sigstore");
const load = createRequire(import.meta.url);
const { bundleToJSON } = load(path.join(library, "bundle"));
const { CIContextProvider, DEFAULT_FULCIO_URL, DEFAULT_REKOR_URL, FulcioSigner, MessageSignatureBundleBuilder, RekorWitness } = load(
  path.join(library, "sign"),
);

const patience = { timeout: 30_000, retry: 3 };
const signer = new FulcioSigner({ fulcioBaseURL: DEFAULT_FULCIO_URL, identityProvider: new CIContextProvider("sigstore"), ...patience });
const witness = new RekorWitness({ rekorBaseURL: DEFAULT_REKOR_URL, ...patience });
const bundle = await new MessageSignatureBundleBuilder({ signer, witnesses: [witness] }).create({ data: readFileSync(0) });
console.log(JSON.stringify(bundleToJSON(bundle)));
