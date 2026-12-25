import { sql } from "@amp/backend/db";
import { sha256 } from "@amp/backend/lib/ids";

/** A document the archive knows, without an original: the version that a paid call names, and the expression its work is on. */
export async function namedDocument(name: string): Promise<{ version: string; expression: string }> {
  const [instrument, version, expression] = [sha256(`instrument ${name}`), sha256(`version ${name}`), sha256(`expression ${name}`)];
  await sql`INSERT INTO policy.instruments(id,identity) VALUES(${instrument},'{}')`;
  await sql`INSERT INTO policy.versions(id,instrument_id,version_key) VALUES(${version},${instrument},'synthetic')`;
  await sql`INSERT INTO policy.expressions(id,version_id,language,kind) VALUES(${expression},${version},'es','original')`;
  return { version, expression };
}
