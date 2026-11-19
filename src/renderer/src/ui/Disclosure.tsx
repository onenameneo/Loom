import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Collapsible } from "radix-ui";

type RootProps = ComponentPropsWithoutRef<typeof Collapsible.Root>;

export function Disclosure({
  open,
  onOpenChange,
  trigger,
  afterTrigger,
  afterContent,
  children,
  className,
  contentClassName,
  rootProps,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  afterTrigger?: ReactNode;
  afterContent?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  rootProps?: Record<string, unknown>;
}) {
  return (
    <Collapsible.Root open={open} onOpenChange={onOpenChange} className={className} {...(rootProps as Omit<RootProps, "open" | "onOpenChange" | "className">)}>
      <Collapsible.Trigger asChild>{trigger}</Collapsible.Trigger>
      {afterTrigger}
      <Collapsible.Content forceMount className={contentClassName} aria-hidden={!open} {...(!open ? { inert: "" } : {})}>
        {children}
      </Collapsible.Content>
      {afterContent}
    </Collapsible.Root>
  );
}
