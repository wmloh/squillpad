// Matches the guide to the theme saved by the app in this browser; dark is the default.
(() => {
  const key = "squillpad:application-preferences:v1";
  try {
    const owner = localStorage.getItem("squillpad:application-preferences-owner:v1");
    const stored =
      (owner === null ? null : localStorage.getItem(`${key}:profile:${encodeURIComponent(owner)}`)) ??
      localStorage.getItem(key);
    if (JSON.parse(stored ?? "null")?.theme === "light") {
      document.documentElement.dataset.theme = "light";
    }
  } catch {
    // Restricted storage keeps the default theme.
  }
})();
