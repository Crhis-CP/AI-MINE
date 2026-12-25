import { sql, type Db } from "../db.ts";

/** Connections share the service behind their API origin; model name, key and URL path do not split its quota. */
export function modelBudgetService(endpoint: string, environmentService?: string): string {
  const url = new URL(endpoint),
    host = url.hostname.toLowerCase();
  const known: Record<string, string> = {
    "api.deepseek.com": "deepseek",
    "api.xiaomimimo.com": "mimo",
    "open.bigmodel.cn": "zhipu",
    "dashscope.aliyuncs.com": "dashscope",
    "dashscope-intl.aliyuncs.com": "dashscope",
    "dashscope-us.aliyuncs.com": "dashscope",
  };
  return known[host] ?? environmentService ?? `model:${url.host.toLowerCase()}`;
}
/** Explicit operator settings always win over initial values. Creating a connection makes its quota editable before testing it. */
export async function ensureModelBudget(service: string, db: Db = sql) {
  await db`INSERT INTO budgets(service,per_minute,per_hour,per_day,note) VALUES(${service},100,2000,20000,'模型服务共享请求次数；重试也计入') ON CONFLICT(service) DO NOTHING`;
}
