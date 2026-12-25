export const POLICY_MODEL_BINDING_VERSION = "physical-model-1";
/**
 * How often every document has been judged and written anew by the models of the day. It is raised by one after a change
 * of model, once the Owner has agreed to what that costs (docs/runbooks/exam.md), and at the latest together with the next
 * change of a prompt that interprets: that has every document interpreted anew anyway, and beside a 初筛 by the model
 * before no qualification would cover it. There is one number for the 初筛, the translation and the interpretation,
 * because a page rests on the models of all.
 */
export const WRITTEN_ANEW: number = 0;
