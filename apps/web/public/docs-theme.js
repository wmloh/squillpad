// Use the app's cached theme until the reader chooses a guide theme.
(() => {
  const key = "squillpad:application-preferences:v1";
  const guideKey = "squillpad:guide-theme:v1";
  const root = document.documentElement;
  try {
    const guideTheme = localStorage.getItem(guideKey);
    if (guideTheme === "light" || guideTheme === "dark") {
      root.dataset.theme = guideTheme;
    } else {
      const theme = new URLSearchParams(location.search).get("theme");
      const appTheme =
        theme === "light" || theme === "dark"
          ? theme
          : JSON.parse(localStorage.getItem(key) ?? "null")?.theme;
      if (appTheme === "light") root.dataset.theme = "light";
    }
  } catch {
    // Restricted storage keeps the default theme.
  }

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.querySelector("#theme-toggle");
    if (button === null) return;
    const updateLabel = () => {
      const label = `Switch to ${root.dataset.theme === "light" ? "dark" : "light"} mode`;
      button.setAttribute("aria-label", label);
      button.title = label;
    };
    updateLabel();
    button.addEventListener("click", () => {
      const next = root.dataset.theme === "light" ? "dark" : "light";
      root.dataset.theme = next;
      updateLabel();
      try {
        localStorage.setItem(guideKey, next);
      } catch {
        // The theme still changes for this visit.
      }
    });
  });
})();
