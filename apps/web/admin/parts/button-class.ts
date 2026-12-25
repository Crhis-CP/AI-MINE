type Variant = "primary" | "secondary";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-contrast hover:bg-accent-ink disabled:opacity-45",
  secondary: "border border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink disabled:opacity-50",
};
const SIZES = { md: "h-9 px-4 text-[13.5px]", lg: "h-11 px-5 text-[14.5px]" };

/** The pill button of the pages outside the console: sign-in and the error page. */
export function buttonClass(variant: Variant = "secondary", size: keyof typeof SIZES = "md"): string {
  return `inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] ${SIZES[size]} ${VARIANTS[variant]}`;
}
