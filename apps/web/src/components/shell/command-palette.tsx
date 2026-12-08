import { Search } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";

// cmdk and the commands load on the first ⌘K or click; every page ships only the button.
const loadPaletteDialog = () => import("./command-palette-dialog");
const prefetchPaletteDialog = (): void => {
  loadPaletteDialog().catch(() => undefined);
};
const CommandPaletteDialog = lazy(() => loadPaletteDialog().then((m) => ({ default: m.CommandPaletteDialog })));

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  // Stays mounted after the first open; the dialog content itself still unmounts when closed.
  const [requested, setRequested] = useState(false);

  const changeOpen = (next: boolean): void => {
    if (next) setRequested(true);
    setOpen(next);
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setRequested(true);
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button
          className="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-muted-foreground transition-[background-color,color] duration-[var(--duration-fast)] hover:bg-[var(--glass-hover)] hover:text-foreground"
          title="Commands"
          type="button"
          onPointerEnter={prefetchPaletteDialog}
          onFocus={prefetchPaletteDialog}
        >
          <Search className="size-[1.125rem]" aria-hidden="true" />
          <span className="sr-only">Commands</span>
          <kbd className="hidden font-sans text-xs font-medium sm:inline">⌘K</kbd>
        </button>
      </DialogTrigger>
      {requested ? (
        <Suspense fallback={null}>
          <CommandPaletteDialog open={open} setOpen={changeOpen} />
        </Suspense>
      ) : null}
    </Dialog>
  );
}
