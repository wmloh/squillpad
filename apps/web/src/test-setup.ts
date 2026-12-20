/// <reference types="vitest/jsdom" />

// Node also exposes Web Storage globals. Use jsdom's origin-scoped storage for browser tests,
// including Node versions where the native localStorage requires a backing file.
const { window: browserWindow } = jsdom as {
  window: Pick<Window, "localStorage" | "sessionStorage">;
};
Object.defineProperties(globalThis, {
  localStorage: { configurable: true, writable: true, value: browserWindow.localStorage },
  sessionStorage: { configurable: true, writable: true, value: browserWindow.sessionStorage },
});
