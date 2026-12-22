// cheerio 1.2.0 needs the node checks that domutils 4 no longer re-exports, and the security fixes exist only in
// 4.1 (GHSA-42h4-gpjh-8xhf and four more; no 3.x backport). Remove this package once cheerio depends on domutils 4.1.
export * from "domutils-upstream";
export { hasChildren, isCDATA, isComment, isDocument, isTag, isText } from "domhandler";
