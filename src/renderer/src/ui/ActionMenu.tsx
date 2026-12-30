import type { ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { Ellipsis } from "lucide-react";
export function ActionMenu({
  label,
  children,
  triggerClass,
  contentClass,
}: {
  label: string;
  children: ReactNode;
  triggerClass: string;
  contentClass: string;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={label} title={label} className={triggerClass}>
          <Ellipsis size={15} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="end" sideOffset={4} className={contentClass}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
