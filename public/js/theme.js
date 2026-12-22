// Light, dark, or whatever the system says. A choice is kept in this browser; choosing what the
// system already shows drops it, so the app follows the system again. The document applies a kept
// choice before the first paint (the inline script in index.html).
const KEY = "locodeck_theme";
const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

export function isDark() {
  const pinned = document.documentElement.dataset.theme;
  return pinned ? pinned === "dark" : systemDark();
}

export function setTheme(theme) {
  const follows = theme === (systemDark() ? "dark" : "light");
  if (follows) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    if (follows) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // without storage the choice lasts until the page is closed
  }
}
