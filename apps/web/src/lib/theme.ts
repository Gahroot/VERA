/** The person's light or dark choice: dark by default, stored per browser in `vera_theme`. */
export const THEME_KEY = "vera_theme";

export type ThemeChoice = "light" | "dark";

export function currentTheme(): ThemeChoice {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function setTheme(choice: ThemeChoice): void {
  document.documentElement.dataset.theme = choice;
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
  window.dispatchEvent(new Event("vera-theme"));
}

export function subscribeTheme(onChange: () => void): () => void {
  window.addEventListener("vera-theme", onChange);
  return () => window.removeEventListener("vera-theme", onChange);
}
