// The letter that stands for a company beside its name.
const SIZES = {
  /** In a row of a card. */
  md: "size-8 bg-bg text-[15px]",
  /** At the head of its page. */
  lg: "size-11 bg-surface text-[22px]",
} as const;

export function Mark({ letter, size = "md" }: { letter: string; size?: keyof typeof SIZES }) {
  return (
    <span aria-hidden="true" className={`grid flex-none place-items-center rounded-full font-semibold leading-none text-accent ${SIZES[size]}`}>
      {letter}
    </span>
  );
}
