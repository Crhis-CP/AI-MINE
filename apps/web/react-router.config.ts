import type { Config } from "@react-router/dev/config";

/** Two apps, built one at a time: the reader's site and the admin. server.ts serves both, by host. */
const group = process.env.WEB_ROUTE_GROUP || "reader";
if (group !== "reader" && group !== "private") throw new Error("WEB_ROUTE_GROUP must be reader or private");

export default {
  ssr: true,
  appDirectory: group === "reader" ? "reader" : "admin",
  buildDirectory: `build/${group}`,
  // The whole route manifest ships with the page: no /__manifest?paths=… requests, whose answers are
  // cacheable for a year while a CDN's page cache would not key them on paths or version.
  routeDiscovery: { mode: "initial" },
} satisfies Config;
