import { act, StrictMode, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  DEFAULT_PROFILE_SETTINGS,
  type ProfileApplicationPreferences,
  type ProfileSettings,
} from "@squillpad/core-model";
import { expect, it, vi } from "vitest";
import { loadApplicationPreferences } from "./application-preferences";
import { useProfilePreferences } from "./useProfilePreferences";

const noop = () => undefined;
const update = (callback: () => void) => act(() => Promise.resolve().then(callback));
// Each distinct theme and page background pair tags one write in the sequence below.
const tag = ({ theme, pageBackground }: ProfileApplicationPreferences) => `${theme}/${pageBackground}`;
const LOCAL = { theme: "light", pageBackground: "blank" } as const;
const FIRST_SIGN_IN = { theme: "light", pageBackground: "ruled" } as const;
const FIRST_EDIT = { theme: "dark", pageBackground: "blank" } as const;
const SECOND_SIGN_IN = { theme: "dark", pageBackground: "grid" } as const;
const SIGNED_OUT_EDIT = { theme: "light", pageBackground: "grid" } as const;

it("keeps local preferences account-scoped and drops queued writes and retries from the previous profile", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const dispatched: string[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    expect(input).toBe("/api/profile/settings");
    expect(init?.method).toBe("PUT");
    if (typeof init?.body !== "string") throw new Error("Expected a JSON body");
    const { settings, expectedUsername } = JSON.parse(init.body) as {
      settings: ProfileSettings;
      expectedUsername: string;
    };
    // A retired setting carried by an older profile is not written back.
    expect(settings.application).not.toHaveProperty("textScalePercent");
    const written = tag(settings.application);
    dispatched.push(written);
    expect(expectedUsername).toBe(written === tag(SECOND_SIGN_IN) ? "second" : "first");
    if (written === tag(FIRST_SIGN_IN)) {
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

  const signIn = (username: string, application: ProfileApplicationPreferences) =>
    update(() => {
      preferences.openProfileSession({
        authenticated: true,
        hostAuthorized: true,
        username,
        profileSettingsAvailable: true,
        profileSettings: {
          ...DEFAULT_PROFILE_SETTINGS,
          application: { ...application, textScalePercent: 110 } as ProfileApplicationPreferences,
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
    await update(() => preferences.setApplicationPreferences(LOCAL));
    expect(fetch).not.toHaveBeenCalled();
    expect(loadApplicationPreferences(localStorage)).toEqual(LOCAL);

    await signIn("first", FIRST_SIGN_IN);
    await update(() => preferences.setApplicationPreferences(FIRST_EDIT));
    expect(dispatched).toEqual([tag(FIRST_SIGN_IN)]);

    await signIn("second", SECOND_SIGN_IN);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(dispatched).toEqual([tag(FIRST_SIGN_IN), tag(SECOND_SIGN_IN)]);
    expect(preferences.authenticatedUsername).toBe("second");
    expect(preferences.applicationPreferences).toEqual(SECOND_SIGN_IN);
    expect(loadApplicationPreferences(localStorage, "first")).toEqual(FIRST_EDIT);
    expect(loadApplicationPreferences(localStorage, "second")).toEqual(SECOND_SIGN_IN);
    expect(loadApplicationPreferences(localStorage)).toEqual(LOCAL);

    await update(() => {
      preferences.invalidateProfileSession();
      preferences.setApplicationPreferences(SIGNED_OUT_EDIT);
    });
    expect(dispatched).toEqual([tag(FIRST_SIGN_IN), tag(SECOND_SIGN_IN)]);
    expect(loadApplicationPreferences(localStorage, "second")).toEqual(SECOND_SIGN_IN);
  } finally {
    await update(() => root.unmount());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
