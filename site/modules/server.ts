import policy from "@amp/policy/server";
import metals from "@amp/metals/server";
/** Only API and worker entry points install server handlers. */
export const SERVER_MODULES = [metals, policy] as const;
