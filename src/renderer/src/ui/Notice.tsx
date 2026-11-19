import type { ReactNode } from "react";
import { cn } from "./styles";

export function Notice({
  tone = "warn",
  role,
  children,
  className,
}: {
  tone?: "warn" | "ok";
  role?: "alert" | "status";
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn(tone === "ok" ? "ok-note" : "warn-note", className)} role={role}>{children}</div>;
}
