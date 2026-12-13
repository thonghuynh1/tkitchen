import type * as React from "react";
import { cn } from "@/lib/utils";

type BadgeVariant = "default" | "secondary" | "outline" | "destructive";

const BADGE_BASE = "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap";

const BADGE_VARIANTS: Readonly<Record<BadgeVariant, string>> = {
  default: "border-transparent bg-primary text-primary-foreground",
  destructive: "border-transparent bg-destructive text-white",
  outline: "border-border text-foreground",
  secondary: "border-transparent bg-secondary text-secondary-foreground",
};

type BadgeProps = React.ComponentProps<"span"> & {
  readonly variant?: BadgeVariant;
};

function Badge({ className, variant = "default", ...props }: BadgeProps): React.JSX.Element {
  return <span data-slot="badge" className={cn(BADGE_BASE, BADGE_VARIANTS[variant], className)} {...props} />;
}

export { Badge };
