import { act, StrictMode, useRef } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_PROFILE_SETTINGS, type ProfileSettings } from "@squillpad/core-model";
import { expect, it, vi } from "vitest";
import { loadApplicationPreferences } from "./application-preferences";
import { useProfilePreferences } from "./useProfilePreferences";

const noop = () => undefined;
const update = (callback: () => void) => act(() => Promise.resolve().then(callback));

it("keeps local preferences account-scoped and drops queued writes and retries from the previous profile", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const dispatched: number[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    expect(input).toBe("/api/profile/settings");
    expect(init?.method).toBe("PUT");
    if (typeof init?.body !== "string") throw new Error("Expected a JSON body");
    const { settings, expectedUsername } = JSON.parse(init.body) as {
      settings: ProfileSettings;
      expectedUsername: string;
    };
    const scale = settings.application.textScalePercent!;
    dispatched.push(scale);
    expect(expectedUsername).toBe(scale === 115 ? "second" : "first");
    if (scale === 110) {
      return Promise.resolve(
        Response.json(
          { error: "Repository snapshot operation in progress; retry shortly" },
          { status: 409 },
        ),
      );
    }
    return Promise.resolve(Response.json({ settings }));
  });
  let preferences!: ReturnType<typeof useProfilePreferences>;
  function Harness() {
    preferences = useProfilePreferences({
      clientReadOnly: false,
      clientReadOnlyRef: useRef(false),
      setBusy: noop,
      setError: noop,
    });
    return null;
  }

  const signIn = (username: string, textScalePercent: number) =>
    update(() => {
      preferences.openProfileSession({
        authenticated: true,
        hostAuthorized: true,
        username,
        profileSettingsAvailable: true,
        profileSettings: {
          ...DEFAULT_PROFILE_SETTINGS,
          application: { ...DEFAULT_PROFILE_SETTINGS.application, textScalePercent },
        },
      });
    });

  try {
    await update(() =>
      root.render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      ),
    );
    await update(() => preferences.updateApplicationTextScalePercent(105));
    expect(fetch).not.toHaveBeenCalled();
    expect(loadApplicationPreferences(localStorage).textScalePercent).toBe(105);

    await signIn("first", 110);
    await update(() => preferences.updateApplicationTextScalePercent(120));
    expect(dispatched).toEqual([110]);

    await signIn("second", 115);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(dispatched).toEqual([110, 115]);
    expect(preferences.authenticatedUsername).toBe("second");
    expect(preferences.applicationPreferences.textScalePercent).toBe(115);
    expect(loadApplicationPreferences(localStorage, "first").textScalePercent).toBe(120);
    expect(loadApplicationPreferences(localStorage, "second").textScalePercent).toBe(115);
    expect(loadApplicationPreferences(localStorage).textScalePercent).toBe(105);

    await update(() => {
      preferences.invalidateProfileSession();
      preferences.updateApplicationTextScalePercent(90);
    });
    expect(dispatched).toEqual([110, 115]);
    expect(loadApplicationPreferences(localStorage, "second").textScalePercent).toBe(115);
  } finally {
    await update(() => root.unmount());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
