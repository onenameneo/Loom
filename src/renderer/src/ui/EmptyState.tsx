import type { ReactNode } from "react";
import { cn } from "./styles";

export function EmptyState({
  title,
  body,
  action,
  compact = false,
  className,
}: {
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("empty-state", compact && "compact", className)}>
      <div className="empty-state__title">{title}</div>
      {body && <div className="empty-state__body">{body}</div>}
      {action}
    </div>
  );
}
