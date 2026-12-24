/**
 * Whether a statement of ours turns round what its quote says (TASK-1064): “可以在作业区以外勘查” of “不得在作业区以外勘查”.
 * Pure. Only plain cases are told: a sentence that says both, forbids something but for a condition, or sets a limit, may
 * be put either way.
 */
import { foldKeepingPositions } from "../../core/written-dates.ts";

const FORBIDS = /不得|不准|不允许|不可以|禁止|严禁|\bno\s+(?:se\s+)?(?:podran?|deberan?|pueden?|deben?)\b|\bprohib\w*/gu,
  /** “不得超过 5 吨”, “no podrán percibir regalías superiores al 3%”: whoever says how much is allowed says the same. */
  LIMITS =
    /超过|超出|超越|超标|突破|逾越|高于|低于|少于|多于|大于|小于|晚于|早于|迟于|以上|以下|以内|\b(?:exced\w*|supera\w*|superior\w*|inferior\w*|mayor(?:es)?|menor(?:es)?|mas|menos)\b/u,
  /** What else may be said of the same: that it is allowed, or must be, or when it is not forbidden. */
  BIDS = /应|必须|须|可以|有权|允许|需要|\b(?:podran?|deberan?|pueden?|deben?|tendran?|debiendo|pudiendo|obliga\w*|faculta\w*|autori[zc]\w*)\b/u,
  UNLESS = /未|没有|除|但|方可|才能|\b(?:sin|salvo|excepto|hasta\s+tanto|mientras|previ[ao]s?)\b/u,
  /** Any word by which something is denied, left out or limited; what is allowed only after something else is forbidden without it. */
  DENIES =
    /不|未|无|禁|免|非|除|没|停|拒|只|仅|限|至多|最多|至少|最低|最高|以内|方可|方能|才[可能准]|\b(?:previ[ao]s?|previamente|siempre\s+que|recien|no|ni|sin|nunca|tampoco|ningun[ao]?|salvo|except\w*|exceptu\w*|prohib\w*|impid\w*|imped\w*|exclu\w*|exen\w*|exim\w*|abst\w*|absten\w*|deneg\w*|rechaz\w*|restring\w*|veda\w*|incompatib\w*|solo|solamente|unicamente|hasta|maxim[ao]s?|minim[ao]s?|menos|inferior\w*)\b/u,
  /** Of ours: that something is allowed or has to be done. */
  LETS =
    /可以|(?<!许|认)可(?![行燃采利研能再靠视控溶降抗])|能(?![源耗力量效见])|有权|允许|准许|必须|应(?![急对用付收力税变答邀聘届征])|须(?!知)|需(?!求)|要(?![求点件素害])/u,
  NOT = /不|未|无|禁|免|非|除|没|停|拒|只|仅|限|至多|最多|至少|最低|最高|内/u,
  /** Not “能不能”, “可不可以”. */
  MUST_NOT = /不得|禁止|严禁|不准|(?<!能)不能|(?<!可)不可以/u,
  MAY = /可以|有权|\b(?:podran?|pueden?|pudiendo|faculta\w*)\b/u,
  MUST = /应|必须|须|需要|\b(?:deberan?|deben?|debiendo|tendran?|obliga\w*|requer\w*|requier\w*|exig\w*)\b/u;

/** `quoted`: the words quoted; `sentences`: the whole sentences they are from. */
export function turnedRound(claim: string, quoted: string, sentences: string): string | null {
  const words = foldKeepingPositions(quoted, "NFKD"),
    whole = foldKeepingPositions(sentences, "NFKD");
  const besides = words.replace(FORBIDS, " ");
  if (besides !== words && LETS.test(claim) && ![NOT.test(claim), LIMITS.test(words), UNLESS.test(words), BIDS.test(besides)].some(Boolean))
    return "原文说的是不得这样做";
  if (MUST_NOT.test(claim) && !DENIES.test(whole)) return "原文没有说不得这样做";
  if (/^必须/u.test(claim) && MAY.test(words) && !MUST.test(whole)) return "原文说的是可以，不是必须";
  return null;
}
