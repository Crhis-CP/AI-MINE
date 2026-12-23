// A line above a list about what is missing from it, with what can be done beside it (TASK-1043).
import type { ComponentProps } from "react";
import { TEXT_BUTTON } from "./buttons.ts";

export function Banner({ className = "", ...rest }: ComponentProps<"p">) {
  return (
    <p
      {...rest}
      className={`mb-4 flex flex-wrap items-center gap-x-3 rounded-[12px] bg-bg-sunk px-4 py-2.5 text-[15px] leading-[22px] text-ink-2 ${className}`}
    />
  );
}
/** A button in that line: a finger's height, without making the line taller. */
export const BANNER_BUTTON = `${TEXT_BUTTON} !-my-2.5`;
