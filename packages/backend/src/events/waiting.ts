import { RuntimeControlChanged } from "../operations/lane-controls.ts";
import { ModelPostReceiptGuardError } from "../providers/llm.ts";
import { isModelRouteWaiting, modelRouteWaitSeconds } from "../providers/model-fallback.ts";
import { BudgetExceededError, ReceiptBusyError, ReceiptUnknownError } from "../providers/receipts.ts";

/** The event work did not fail: a control, the budget, a receipt or the model's route makes it wait, and it runs again later. */
export const isWaitingError = (error: unknown): boolean =>
  error instanceof RuntimeControlChanged ||
  error instanceof ModelPostReceiptGuardError ||
  error instanceof ReceiptBusyError ||
  error instanceof ReceiptUnknownError ||
  error instanceof BudgetExceededError ||
  isModelRouteWaiting(error);

export const waitSeconds = (error: unknown): number =>
  error instanceof BudgetExceededError ? Math.max(1, error.retryAfterSeconds) : modelRouteWaitSeconds(error, 60);
