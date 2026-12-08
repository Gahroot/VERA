
import { X } from "lucide-react";
import type { ComponentProps } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const Sheet = Dialog;
const SheetTrigger = DialogTrigger;
const SheetClose = DialogClose;

function SheetContent({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof DialogContent>, "bare" | "overlayClassName" | "showCloseButton">) {
  return (
    <DialogContent
      bare
      showCloseButton={false}
      overlayClassName="fixed inset-0 z-50 bg-black/40 data-[state=closed]:animate-out data-[state=open]:animate-in"
      className={cn(
        "glass-strong fixed inset-y-2 left-2 z-50 w-[min(22rem,calc(100%-2rem))] overflow-y-auto rounded-[var(--radius-card)] text-foreground outline-none data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left",
        className,
      )}
      {...props}
    >
      {children}
      <DialogClose className="absolute top-3 right-3 grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-foreground">
        <X className="size-5" aria-hidden="true" />
        <span className="sr-only">Close navigation</span>
      </DialogClose>
    </DialogContent>
  );
}

function SheetTitle(props: Omit<ComponentProps<typeof DialogTitle>, "bare">) {
  return <DialogTitle bare {...props} />;
}

function SheetDescription(props: Omit<ComponentProps<typeof DialogDescription>, "bare">) {
  return <DialogDescription bare {...props} />;
}

export { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger };
