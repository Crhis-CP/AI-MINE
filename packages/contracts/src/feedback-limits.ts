// What a reader's message may hold, as plain values: the page shows them without the schemas (http/public.ts).
export const FEEDBACK_LIMITS = {
  minText: 2,
  maxText: 5000,
  maxEmail: 200,
  screenshotBytes: 8 * 1024 * 1024,
  imagePixels: 60_000_000,
  perMinute: 5,
  perHour: 3,
  attemptsPerHour: 20,
  pauseSeconds: 3600,
  emailPauseSeconds: 48 * 3600,
} as const;

/** An address a reply can go to, already trimmed. */
export const isEmailAddress = (value: string) => value.length <= FEEDBACK_LIMITS.maxEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
