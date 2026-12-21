import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";
import {
  DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES,
  type DiagramConnectorPreferences,
  isProfileSettingsExport,
  readFavoritePageIds,
  readHomeBoardPins,
  type HomeBoardPin,
  readKeyboardPanSpeedMultiplier,
  resolveShortcutBindings,
  serializeProfileSettingsExport,
  shortcutOverridesFromBindings,
  type ShortcutBindings,
  type ProfileDrawingPalettes,
  type ProfileSettings,
  type ProfileSettingsExport,
} from "@squillpad/core-model";
import {
  clampCanvasToolbarHeight,
  DEFAULT_CANVAS_TOOLBAR_HEIGHT,
  downloadExport,
  loadDrawingPreferences,
  loadProfileDrawingPreferences,
  normalizeProfileDrawingPalettes,
  saveDrawingPreferences,
} from "@squillpad/ui";
import type { AuthenticationStatusResponse } from "./app-types";
import {
  loadApplicationPreferences,
  loadProfileApplicationPreferences,
  saveApplicationPreferences,
} from "./application-preferences";
import { errorMessage, requestJson, withRepositoryOperationRetry } from "./host-api";

const PROFILE_SETTINGS_IMPORT_MAX_BYTES = 256 * 1024;

interface ProfileSession {
  readonly username: string;
  queue: Promise<unknown>;
}

export function useProfilePreferences({
  clientReadOnly,
  clientReadOnlyRef,
  setBusy,
  setError,
}: {
  readonly clientReadOnly: boolean;
  readonly clientReadOnlyRef: RefObject<boolean>;
  readonly setBusy: (busy: boolean) => void;
  readonly setError: (error: string | undefined) => void;
}) {
  const [applicationPreferences, setApplicationPreferences] = useState(() =>
    loadApplicationPreferences(typeof window === "undefined" ? undefined : window.localStorage),
  );
  const [drawingPreferences, setDrawingPreferences] = useState(() =>
    loadDrawingPreferences(typeof window === "undefined" ? undefined : window.localStorage),
  );
  const [keyboardPanSpeedMultiplier, setKeyboardPanSpeedMultiplier] = useState(
    DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  );
  const [keyboardShortcuts, setKeyboardShortcuts] = useState<ShortcutBindings>(() =>
    resolveShortcutBindings(undefined),
  );
  const [palmRejection, setPalmRejection] = useState(false);
  const [profileDrawingPalettes, setProfileDrawingPalettes] = useState(() =>
    normalizeProfileDrawingPalettes(undefined),
  );
  const [canvasToolbarHeight, setCanvasToolbarHeight] = useState(DEFAULT_CANVAS_TOOLBAR_HEIGHT);
  const [canvasToolbarHeightDraft, setCanvasToolbarHeightDraft] = useState(
    String(DEFAULT_CANVAS_TOOLBAR_HEIGHT),
  );
  const [diagramConnectorPreferences, setDiagramConnectorPreferences] = useState(
    DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES,
  );
  const [homeBoardPins, setHomeBoardPins] = useState<readonly HomeBoardPin[]>([]);
  const [favoritePageIds, setFavoritePageIds] = useState<readonly string[]>([]);
  const [session, setSession] = useState<ProfileSession>();
  const [profileSettingsReady, setProfileSettingsReady] = useState(false);
  const sessionRef = useRef<ProfileSession>(undefined);
  const hasUsedProfileCache = useRef(false);
  const profileSettingsImportRef = useRef<HTMLInputElement>(null);
  const authenticatedUsername = session?.username;

  const invalidateProfileSession = useCallback(() => {
    sessionRef.current = undefined;
  }, []);

  useEffect(() => invalidateProfileSession, [invalidateProfileSession]);

  const applyProfileSettings = useCallback((settings: ProfileSettings) => {
    setApplicationPreferences(settings.application);
    setDrawingPreferences(settings.drawing);
    setKeyboardPanSpeedMultiplier(settings.keyboardPanSpeedMultiplier);
    setKeyboardShortcuts(resolveShortcutBindings(settings.keyboardShortcuts));
    setPalmRejection(settings.palmRejection);
    setProfileDrawingPalettes(normalizeProfileDrawingPalettes(settings.drawingPalettes));
    setCanvasToolbarHeight(clampCanvasToolbarHeight(settings.toolbarHeight));
    setFavoritePageIds(readFavoritePageIds(settings.favoritePageIds));
    setHomeBoardPins(readHomeBoardPins(settings.homeBoardPins));
    setDiagramConnectorPreferences(
      settings.diagramConnectorPreferences ?? DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES,
    );
  }, []);

  const openProfileSession = useCallback(
    (status: AuthenticationStatusResponse | undefined) => {
      const username = status?.username;
      const storage = window.localStorage;
      const next =
        username === undefined
          ? undefined
          : {
              username,
              queue: Promise.resolve(),
            };
      sessionRef.current = next;
      setSession(next);
      setProfileSettingsReady(status?.profileSettingsAvailable === true);
      const cachedApplication =
        username === undefined
          ? loadApplicationPreferences(storage)
          : loadProfileApplicationPreferences(storage, username);
      const cachedDrawing =
        username === undefined
          ? loadDrawingPreferences(storage)
          : loadProfileDrawingPreferences(storage, username);
      if (username !== undefined) hasUsedProfileCache.current = true;
      if (status?.profileSettings !== undefined) {
        applyProfileSettings(status.profileSettings);
      } else {
        setApplicationPreferences(cachedApplication);
        setDrawingPreferences(cachedDrawing);
        setKeyboardPanSpeedMultiplier(DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER);
        setKeyboardShortcuts(resolveShortcutBindings(undefined));
        setPalmRejection(false);
        setProfileDrawingPalettes(normalizeProfileDrawingPalettes(undefined));
        setCanvasToolbarHeight(DEFAULT_CANVAS_TOOLBAR_HEIGHT);
        setFavoritePageIds([]);
        setHomeBoardPins([]);
        setDiagramConnectorPreferences(DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES);
      }
    },
    [applyProfileSettings],
  );

  const currentProfileSettings = useCallback((): ProfileSettings => {
    const shortcutOverrides = shortcutOverridesFromBindings(keyboardShortcuts);
    return {
      application: applicationPreferences,
      drawing: drawingPreferences,
      keyboardPanSpeedMultiplier,
      toolbarHeight: canvasToolbarHeight,
      palmRejection,
      drawingPalettes: profileDrawingPalettes,
      favoritePageIds,
      homeBoardPins,
      diagramConnectorPreferences,
      // Profiles that keep the defaults leave the field out.
      ...(Object.keys(shortcutOverrides).length === 0
        ? {}
        : { keyboardShortcuts: shortcutOverrides }),
    };
  }, [
    applicationPreferences,
    drawingPreferences,
    keyboardPanSpeedMultiplier,
    keyboardShortcuts,
    canvasToolbarHeight,
    palmRejection,
    profileDrawingPalettes,
    favoritePageIds,
    homeBoardPins,
    diagramConnectorPreferences,
  ]);

  useEffect(() => {
    document.documentElement.dataset.theme = applicationPreferences.theme;

    if (sessionRef.current !== session || (session === undefined && hasUsedProfileCache.current))
      return;
    saveApplicationPreferences(applicationPreferences, window.localStorage, authenticatedUsername);
  }, [applicationPreferences, authenticatedUsername, session]);

  useEffect(() => {
    if (sessionRef.current !== session || (session === undefined && hasUsedProfileCache.current))
      return;
    saveDrawingPreferences(drawingPreferences, window.localStorage, authenticatedUsername);
  }, [authenticatedUsername, drawingPreferences, session]);

  useEffect(() => {
    setCanvasToolbarHeightDraft(String(canvasToolbarHeight));
  }, [canvasToolbarHeight]);

  const sendProfileSettings = useCallback(
    (
      active: ProfileSession,
      url: string,
      method: "POST" | "PUT",
      value: { readonly settings: ProfileSettings } | { readonly export: ProfileSettingsExport },
    ) => {
      // Check the session at dispatch and after every retry delay, before fetch reads its cookies.
      const request = active.queue
        .catch(() => undefined)
        .then(() =>
          withRepositoryOperationRetry(() => {
            if (sessionRef.current !== active || clientReadOnlyRef.current)
              return Promise.resolve(undefined);
            return requestJson<{ readonly settings: ProfileSettings }>(url, {
              method,
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...value, expectedUsername: active.username }),
            });
          }),
        );
      active.queue = request;
      return request;
    },
    [clientReadOnlyRef],
  );

  useEffect(() => {
    if (
      session === undefined ||
      !profileSettingsReady ||
      clientReadOnly ||
      sessionRef.current !== session
    )
      return;
    let current = true;
    void sendProfileSettings(session, "/api/profile/settings", "PUT", {
      settings: currentProfileSettings(),
    }).catch((reason: unknown) => {
      if (current && sessionRef.current === session) setError(errorMessage(reason));
    });
    return () => {
      current = false;
    };
  }, [
    clientReadOnly,
    currentProfileSettings,
    profileSettingsReady,
    sendProfileSettings,
    session,
    setError,
  ]);

  const exportProfileSettings = () => {
    if (authenticatedUsername === undefined) return;
    try {
      downloadExport(
        `${authenticatedUsername}-squillpad-profile.json`,
        serializeProfileSettingsExport(currentProfileSettings()),
        "application/json;charset=utf-8",
      );
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const importProfileSettings = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file === undefined || session === undefined || clientReadOnlyRef.current) return;
    setBusy(true);
    setError(undefined);
    try {
      if (file.size > PROFILE_SETTINGS_IMPORT_MAX_BYTES) {
        throw new Error("Could not import profile settings: the file must be 256 KiB or smaller.");
      }
      const parsed: unknown = JSON.parse(await file.text());
      if (!isProfileSettingsExport(parsed)) {
        throw new Error(
          "Could not import profile settings: choose a file made by Export profile settings.",
        );
      }
      const result = await sendProfileSettings(session, "/api/profile/settings/import", "POST", {
        export: parsed,
      });
      if (result !== undefined && sessionRef.current === session) {
        applyProfileSettings(result.settings);
        setProfileSettingsReady(true);
      }
    } catch (reason) {
      if (sessionRef.current === session) setError(errorMessage(reason));
    } finally {
      if (sessionRef.current === session) setBusy(false);
    }
  };

  const saveProfileFavoritePageIds = useCallback(
    (ids: readonly string[]) => {
      if (!clientReadOnlyRef.current) setFavoritePageIds(ids);
    },
    [clientReadOnlyRef],
  );

  const saveDiagramConnectorPreferences = useCallback(
    (preferences: DiagramConnectorPreferences) => {
      setDiagramConnectorPreferences(preferences);
    },
    [],
  );

  const commitCanvasToolbarHeight = () => {
    if (clientReadOnlyRef.current) return;
    const rawValue = canvasToolbarHeightDraft.trim();
    const parsedValue = rawValue.length === 0 ? canvasToolbarHeight : Number(rawValue);
    const next = Number.isFinite(parsedValue)
      ? clampCanvasToolbarHeight(parsedValue)
      : canvasToolbarHeight;
    setCanvasToolbarHeightDraft(String(next));
    setCanvasToolbarHeight(next);
  };

  return {
    applicationPreferences,
    setApplicationPreferences,
    authenticatedUsername,
    drawingPreferences,
    setDrawingPreferences,
    keyboardPanSpeedMultiplier,
    palmRejection,
    profileDrawingPalettes,
    canvasToolbarHeight,
    canvasToolbarHeightDraft,
    setCanvasToolbarHeightDraft,
    commitCanvasToolbarHeight,
    profileSettingsImportRef,
    exportProfileSettings,
    importProfileSettings,
    invalidateProfileSession,
    openProfileSession,
    updateKeyboardPanSpeedMultiplier: (multiplier: number) => {
      if (!clientReadOnlyRef.current)
        setKeyboardPanSpeedMultiplier(readKeyboardPanSpeedMultiplier(multiplier));
    },
    keyboardShortcuts,
    saveKeyboardShortcuts: (bindings: ShortcutBindings) => {
      if (!clientReadOnlyRef.current) setKeyboardShortcuts(bindings);
    },
    savePalmRejection: (enabled: boolean) => {
      if (!clientReadOnlyRef.current) setPalmRejection(enabled);
    },
    saveProfileDrawingPalettes: (palettes: ProfileDrawingPalettes) => {
      if (!clientReadOnlyRef.current) setProfileDrawingPalettes(palettes);
    },
    /** Favorites live in the profile only while the host offers profile settings. */
    profileFavoritesAvailable: session !== undefined && profileSettingsReady,
    profileFavoritePageIds: favoritePageIds,
    profileHomeBoardPins: homeBoardPins,
    diagramConnectorPreferences,
    saveDiagramConnectorPreferences,
    saveProfileHomeBoardPins: setHomeBoardPins,
    saveProfileFavoritePageIds,
  };
}
