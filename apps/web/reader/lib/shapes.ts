// The shapes a page checks the answers it reads for itself against (packages/contracts), loaded alongside the first such
// answer. What the server drew needs none of them, and with the schema library they are a sixth of what a page would
// download before it can be used (TASK-1043).
export const v3Shapes = () => import("../../app/lib/v3-shapes.ts");
export type V3Shapes = Awaited<ReturnType<typeof v3Shapes>>;
export const siteShapes = async () => (await import("@amp/contracts/http/public")).schemas;
export const quoteShape = async () => (await import("../feed/quote.ts")).SiteQuote;
