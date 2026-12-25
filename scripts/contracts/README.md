# 对外接口说明

`npm run contracts:gen` 从 `packages/contracts` 的 zod 声明生成 `reference/contracts/v3.openapi.json`（网站在 `/openapi-v3.json` 直接发它）；`npm run contracts:check` 核对它没有过期，并跑实际 HTTP 的兼容用例。站内接口和后台接口的说明只在检查时临时生成，不存文件。生成时只建一个不监听的声明服务器，不读业务数据、凭据，也不调模型。

一条路径或一个结构占一行，方便看差异。OpenAPI 3.1 保留 `const` 的原义；加了可选字段导致结构被内联时，原来的名字不删。
