// The policy exam, offline (TASK-1060): puts the official originals of a paper through the programs that make their
// reader pages, has a model answer the paper's questions from those pages alone, and grades the answers. It gives no
// qualification and changes nothing on the site; that is the worker's job (exam-job.ts, TASK-1061), and what a person
// does about that one on the server stands in policy-exam-server.ts. Usage: docs/runbooks/exam.md.
//
//   node scripts/policy-exam.ts --eval <private repo> --batch ar-20261222 --check
//       no model: are the originals the ones the paper was written from, are the quoted words in them, and how far does
//       each document come before a model is asked. With --work also in the scans and pictures a sitting had recognised
//   node scripts/policy-exam.ts --eval <private repo> --batch ar-20261222 --work <dir> --yuan-cap 5
//       a sitting. Every answer is kept in --work, so the same command goes on where it stopped and pays for nothing twice
//
//   --document <id>   only this document (repeatable)      --rounds <n>      other than the paper's own number
//   --exhaustive      goes on after a round that failed    --out <dir>       report and answers, in the private repo
//   --triage shadow   the keyword gate alone decides what is shown, as POLICY_TRIAGE_ENFORCE=false does
//   --model <key>     the site's own model and key, LLM_* (default), or a preset such as deepseek-v4-pro
//
//   node scripts/policy-exam.ts load|hold|lift|status|report …      the worker's exam, on the server (policy-exam-server.ts)
import path from "node:path";
import { parseArgs } from "node:util";
import { credential } from "@amp/backend/config";
import { promptVersion } from "@amp/backend/editorial/prompts";
import { MODELS } from "@amp/backend/providers/model-presets";
import type { ChainOptions } from "../modules/policy/backend/exam-chain.ts";
import { examPage, examPorts, type ExamSource } from "../modules/policy/backend/exam-page.ts";
import { originalText } from "../modules/policy/backend/pipeline/exam/original-text.ts";
import { INVIGILATOR_PROMPT } from "../modules/policy/backend/pipeline/exam/invigilator.ts";
import { checkOriginals, checkQuotes } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { renderSitting } from "../modules/policy/backend/pipeline/exam/report.ts";
import { sit } from "../modules/policy/backend/pipeline/exam/sitting.ts";
import { examClient, ExamStopped, keptRecognition, openPaper, type Prices, writeReport } from "./policy-exam-core.ts";
import { SERVER_USAGE, serverCommand } from "./policy-exam-server.ts";

/** Yuan per million tokens at double hours, by the provider's own name for the model; official price page 2026-12-22. */
const PRICES: Record<string, Prices> = { "deepseek-flash": { input: 2, output: 8 }, "deepseek-v4-pro": { input: 9, output: 27 } };
const BASE_URL = "https://api.deepseek.com";

const USAGE = `用法：
  node scripts/policy-exam.ts --eval <私有评测仓库> --batch <题卷> --check [--work <目录>]
  node scripts/policy-exam.ts --eval <私有评测仓库> --batch <题卷> --work <目录> --yuan-cap <元> [--document <文书>]… [--rounds <n>]
    [--exhaustive] [--out <目录>] [--triage enforce|shadow] [--model default|deepseek-flash|deepseek-v4-pro]
${SERVER_USAGE}`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    eval: { type: "string" },
    batch: { type: "string" },
    check: { type: "boolean", default: false },
    work: { type: "string" },
    "yuan-cap": { type: "string" },
    document: { type: "string", multiple: true },
    rounds: { type: "string" },
    exhaustive: { type: "boolean", default: false },
    out: { type: "string" },
    triage: { type: "string", default: "enforce" },
    model: { type: "string", default: "default" },
    paper: { type: "string" },
    country: { type: "string" },
    by: { type: "string" },
    reason: { type: "string" },
  },
});

async function main() {
  if (positionals.length) return serverCommand(positionals, values, USAGE);
  const { eval: root, batch } = values;
  if (!root || !batch || !["enforce", "shadow"].includes(values.triage)) throw new Error(USAGE);
  const { paper, read } = openPaper(path.join(root, "exams", "policy", batch));
  checkOriginals(paper, read);
  const source = (recognise: ChainOptions["recognise"]): ExamSource => ({
    paper,
    read: (file) => read(file)!,
    triageEnforced: values.triage === "enforce",
    recognise,
  });

  if (values.check) {
    const recognised = (hash: string) => (values.work ? keptRecognition(path.join(values.work, "answers"), hash) : null);
    const texts = new Map<string, string | null>();
    for (const file of paper.documents.flatMap((document) => document.files)) texts.set(file.sha256, await originalText(read(file)!, recognised(file.sha256)));
    const { checked, byEye } = checkQuotes(paper, (_, file) => texts.get(file.sha256)!);
    console.log(`${paper.title}\n${paper.documents.length} 份文书、${paper.items.length} 道题，指纹 ${paper.fingerprint}`);
    console.log(`原件和题卷一致。引文 ${checked} 处在原件里逐字找到，${byEye} 处在还没有识别过的图片、扫描件或 Word 里，只能用眼看。`);
    console.log("不问模型时，每份文书走到哪一步：");
    for (const document of paper.documents) {
      const { shown, state } = await examPage(
        source(async (file) => recognised(file.sha256)),
        document,
        async () => null,
      );
      console.log(`  ${document.document}\t${shown ? "看得到" : "看不到"}\t${state.replace(/\s+/gu, " ").slice(0, 160)}`);
    }
    return;
  }

  const cap = Number(values["yuan-cap"]);
  const rounds = values.rounds === undefined ? undefined : Number(values.rounds);
  const spec = MODELS[values.model];
  if (!values.work || !(cap > 0) || (rounds !== undefined && !(Number.isInteger(rounds) && rounds > 0)) || !spec) throw new Error(USAGE);
  if (!spec.model) throw new Error("环境里没有 LLM_MODEL");
  const prices = PRICES[spec.model];
  if (!prices) throw new Error(`不知道 ${spec.model} 的单价，花费封不了顶；先把官方单价登记到 scripts/policy-exam.ts`);
  const apiKey = credential("models", spec.apiKeyEnv);
  if (!apiKey) throw new Error(`环境里没有 ${spec.apiKeyEnv}`);
  const baseUrl = credential("models", spec.baseUrlEnv) || BASE_URL;
  // The files of the papers are recognised with the same key, and only DeepSeek itself offers that.
  if (new URL(baseUrl).origin !== BASE_URL) throw new Error(`扫描件要用 DeepSeek 官方接口识别，用的是同一把钥匙；${spec.baseUrlEnv} 现在不是官方接口`);
  const client = examClient({
    spec,
    baseUrl,
    apiKey,
    prices,
    yuanCap: cap,
    dir: path.join(values.work, "answers"),
  });
  try {
    const sitting = await sit(paper, examPorts(source(client.recognise), client.ask), {
      documents: values.document,
      rounds,
      exhaustive: values.exhaustive,
      concurrency: 5,
    });
    const report = renderSitting(paper, sitting, [
      `模型 ${spec.model}（应考和监考用同一个）；监考提示词 ${promptVersion(INVIGILATOR_PROMPT)}。`,
      `初筛${values.triage === "enforce" ? "说了算" : "只看不管，收不收由关键词定"}；扫描件、图片和 Word 附件由文字识别来读，每份文件识别两遍、只买一次。`,
      `这个目录里的回答累计最多花了 ${client.spent().yuan.toFixed(2)} 元（按高峰价算），这一次新买 ${client.spent().bought} 个。`,
    ]);
    writeReport(report, sitting, values.out);
  } catch (error) {
    if (!(error instanceof ExamStopped)) throw error;
    const { yuan, bought } = client.spent();
    throw new Error(
      `没有考完：${error.message}。已经买到的回答都在 ${values.work}，这一次 ${bought} 个，累计最多 ${yuan.toFixed(2)} 元；原样再跑一遍就从这里接着考。`,
    );
  }
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
