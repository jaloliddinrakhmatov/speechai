import * as React from "react";
import { cn } from "./lib/utils";

export type BadgeVariant = "default" | "secondary" | "outline" | "success" | "destructive";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variantClasses: Record<BadgeVariant, string> = {
  default:
    "border-transparent bg-primary text-primary-foreground [.lp-dark_&]:bg-indigo-500/15 [.lp-dark_&]:text-indigo-200",
  secondary: "border-transparent bg-accent text-accent-foreground",
  outline: "border-border text-foreground [.lp-dark_&]:text-white/60",
  // `.lp-dark` (dashboard + marketing) is dark regardless of the OS scheme, so
  // key the light tints off it rather than only `prefers-color-scheme`.
  success:
    "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 [.lp-dark_&]:text-emerald-300",
  destructive:
    "border-transparent bg-red-500/15 text-red-700 dark:text-red-400 [.lp-dark_&]:text-red-300",
};

/** Compact status/role pill. */
export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { className, variant = "default", ...props },
  ref,
) {
  return (
    <span
      ref={ref}
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide",
        variantClasses[variant],
        className,
      )}
      {...props}
    />
  );
});
