import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { currentTheme, setTheme, subscribeTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** The light/dark switch (dark is VERA's default). */
export function ThemeToggle({ className }: Readonly<{ className?: string }>) {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme);
  const dark = theme === "dark";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label="Dark mode"
          aria-pressed={dark}
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-[background-color,color] duration-[var(--duration-fast)] hover:bg-[var(--glass-hover)] hover:text-foreground",
            className,
          )}
          data-part="theme-toggle"
          onClick={() => setTheme(dark ? "light" : "dark")}
          type="button"
        >
          {dark ? <Sun aria-hidden="true" className="size-[1.125rem]" /> : <Moon aria-hidden="true" className="size-[1.125rem]" />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{dark ? "Switch to light mode" : "Switch to dark mode"}</TooltipContent>
    </Tooltip>
  );
}
