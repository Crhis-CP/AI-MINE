import { randomUUID } from "node:crypto";
import { sql } from "@amp/backend/db";

/** Refuses one kind of write, such as "BEFORE INSERT ON reports", until the returned function is called. */
export async function refuseWrites(on: string, when: string): Promise<() => Promise<void>> {
  const name = `refuse_${randomUUID().replaceAll("-", "")}`;
  await sql.unsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic write failure'; END$$;
    CREATE TRIGGER ${name} ${on} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION ${name}()`);
  return async () => {
    await sql.unsafe(`DROP FUNCTION ${name}() CASCADE`);
  };
}
