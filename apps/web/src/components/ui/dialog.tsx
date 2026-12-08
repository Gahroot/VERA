import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/**
 * `bare` drops the default look so a surface that owns its own placement and material (a side
 * sheet, the command palette) keeps exactly its classes. Focus trap, Escape, outside dismissal
 * and focus return are Radix behaviour and stay the same either way.
 */
type BareProp = { bare?: boolean };

function DialogOverlay({
  className,
  bare = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay> & BareProp) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={
        bare
          ? className
          : cn(
              "fixed inset-0 isolate z-50 bg-black/40 duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
              className,
            )
      }
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  bare = false,
  overlayClassName,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> &
  BareProp & {
    showCloseButton?: boolean;
    /** Classes for the backdrop; with `bare`, its only classes. */
    overlayClassName?: string;
  }) {
  return (
    <DialogPortal>
      <DialogOverlay bare={bare} className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={
          bare
            ? className
            : cn(
                "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-[var(--radius-card)] bg-popover p-5 text-sm text-popover-foreground shadow-[var(--glass-rim)] duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
                className,
              )
        }
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button variant="ghost" className="absolute top-2 end-2" size="icon">
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end", className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  bare = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title> & BareProp) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={
        bare ? className : cn("font-heading text-base leading-none font-medium", className)
      }
      {...props}
    />
  );
}

function DialogDescription({
  className,
  bare = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description> & BareProp) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={
        bare
          ? className
          : cn(
              "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
              className,
            )
      }
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
