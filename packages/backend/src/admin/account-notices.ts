import { sendAlert } from "../notify/feishu.ts";
import { audit } from "../identity/audit.ts";
/** Redacted operational notice; failures are recorded without reversing a completed account change. */
export async function accountNotice(kind: "owner_recovery" | "account_change" | "login_traffic", subject: string | null) {
  const title = kind === "owner_recovery" ? "负责人登录恢复已执行" : kind === "login_traffic" ? "后台登录请求增多" : "后台账号权限已更新";
  const lines =
    kind === "owner_recovery"
      ? ["旧会话已撤销；临时密码只能使用一次，15分钟内有效。", "如非预期操作，请通过已登记的服务器恢复渠道核查。"]
      : kind === "login_traffic"
        ? [
            "同一个网络在一个账号上连错 5 次就要等 15 分钟；一个账号 15 分钟内被试满 100 次，就只有登录过后台的浏览器、或还没用的一次性密码能登录。公开阅读不受影响。",
          ]
        : ["相关账号的旧会话已撤销，请在后台账号页核对当前权限。"];
  let delivery: string;
  try {
    delivery = await sendAlert(title, lines);
  } catch {
    delivery = "failed";
  }
  await audit("system", "auth.notice", subject, null, null, { kind, delivery }).catch(() => undefined);
}
