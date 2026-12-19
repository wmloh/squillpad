import { useEffect, useRef, useState } from "react";

import type { AuthenticationStatusResponse } from "./app-types";
import { MoonIcon, SunIcon } from "./AppChrome";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { Dropdown } from "./Dropdown";
import { accessHeaders, clearAccessToken, validateHostUrl } from "./host-access";
import { requestJson } from "./host-api";

export interface ConnectionScreenProps {
  readonly error?: string;
  readonly authentication?: boolean;
  readonly onRetry?: () => void;
  readonly transientOperation?: boolean;
  readonly theme?: "light" | "dark";
  readonly onToggleTheme: () => void;
}

const NEW_PROFILE = ":new";
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function lastProfileKey(projectId: string): string {
  return `squillpad:last-profile:${projectId}`;
}

function readLastProfile(projectId: string | undefined): string | undefined {
  if (projectId === undefined) return undefined;
  try {
    return localStorage.getItem(lastProfileKey(projectId)) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberProfile(projectId: string | undefined, username: string): void {
  if (projectId === undefined) return;
  try {
    localStorage.setItem(lastProfileKey(projectId), username);
  } catch {
    // Signing in still works when browser storage is unavailable.
  }
}

/** Lets a browser client reach a host while keeping project data on that host. */
export function ConnectionScreen({
  error,
  authentication = false,
  onRetry,
  transientOperation = false,
  theme = "dark",
  onToggleTheme,
}: ConnectionScreenProps) {
  const [hostUrl, setHostUrl] = useState("");
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<string>();
  const [selectedProfile, setSelectedProfile] = useState("");
  const [newProfileName, setNewProfileName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordSetup, setPasswordSetup] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [newPassword, setNewPassword] = useState("");
  const [authenticationStatus, setAuthenticationStatus] = useState<AuthenticationStatusResponse>();
  const [profiles, setProfiles] = useState<readonly string[]>([]);
  const creating = selectedProfile === NEW_PROFILE;
  const username = creating ? newProfileName.trim().toLowerCase() : selectedProfile;
  const canRegister = authenticationStatus?.canRegister === true;
  const passwordsRequired = authenticationStatus?.passwordsRequired === true;
  const themeLabel = `Switch to ${theme === "dark" ? "light" : "dark"} mode`;
  const canSubmit = creating
    ? canRegister &&
      PROFILE_NAME_PATTERN.test(username) &&
      (!passwordsRequired || password.length > 0)
    : profiles.includes(username) && (!passwordSetup || (canRegister && password.length > 0));

  useEffect(() => {
    if (!authentication) return;
    const controller = new AbortController();
    const init = { method: "GET", signal: controller.signal };
    void Promise.all([
      requestJson<AuthenticationStatusResponse>("/api/auth/status", init),
      requestJson<{ profiles: readonly string[] }>("/api/auth/profiles", init),
    ])
      .then(([status, { profiles }]) => {
        if (controller.signal.aborted) return;
        const remembered = readLastProfile(status.projectId);
        setAuthenticationStatus(status);
        setProfiles(profiles);
        setSelectedProfile(
          remembered !== undefined && profiles.includes(remembered)
            ? remembered
            : profiles.length === 0 && status.canRegister
              ? NEW_PROFILE
              : "",
        );
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setMessage(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [authentication]);

  useEffect(() => {
    if (passwordSetup && canRegister) passwordInput.current?.focus();
  }, [passwordSetup, canRegister]);

  const selectProfile = (profile: string) => {
    if (profiles.includes(profile)) rememberProfile(authenticationStatus?.projectId, profile);
    setSelectedProfile(profile);
    setPassword("");
    setPasswordSetup(false);
    setMessage(undefined);
  };

  const submitCredentials = async () => {
    if (busy || !canSubmit) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const action = creating ? "register" : "login";
      const response = await fetch(`/api/auth/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...accessHeaders() },
        body: JSON.stringify({
          username,
          ...(password ? { password } : {}),
          ...(passwordSetup ? { setInitialPassword: true } : {}),
        }),
      });
      const body = (await response.json()) as { error?: string; code?: string };
      if (body.code === "password-setup-required" || body.code === "password-mode-changed") {
        const status = await requestJson<AuthenticationStatusResponse>("/api/auth/status", {
          method: "GET",
        });
        setAuthenticationStatus(status);
        const setup = body.code === "password-setup-required" && status.passwordsRequired;
        setPasswordSetup(setup === true);
        setPassword("");
        setBusy(false);
        setMessage(
          !setup
            ? "Password requirements changed. Try signing in again."
            : status.canRegister
              ? "This profile needs a password. Choose one to continue."
              : "Open a current invitation from the host to set a password for this profile.",
        );
        return;
      }
      if (body.code === "password-already-set") {
        setPasswordSetup(false);
        setPassword("");
      }
      if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
      rememberProfile(authenticationStatus?.projectId, username);
      location.reload();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  };

  const manageAccount = async (action: "reset-password" | "remove-account", account: string) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch(`/api/auth/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...accessHeaders() },
        body: JSON.stringify({
          username: account,
          ...(action === "reset-password" ? { password: newPassword } : {}),
        }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
      if (action === "remove-account") {
        const remaining = profiles.filter((profile) => profile !== account);
        setProfiles(remaining);
        if (selectedProfile === account) selectProfile(remaining.length === 0 ? NEW_PROFILE : "");
      }
      setNewPassword("");
      setMessage(
        action === "reset-password"
          ? "Password reset; existing sessions were signed out."
          : "Account removed.",
      );
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setMessage(undefined);
    try {
      const validated = await validateHostUrl(hostUrl);
      location.assign(validated.href);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  };

  return (
    <main className="connection-screen">
      <section className="connection-card" aria-labelledby="connection-title">
        <div className="connection-header">
          <img
            className="brand-mark"
            src={theme === "dark" ? "./brand/dark.svg" : "./brand/light.svg"}
            alt=""
            aria-hidden="true"
          />
          <button
            className="theme-toggle"
            type="button"
            aria-label={themeLabel}
            title={themeLabel}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
        <h1 id="connection-title">
          {authentication
            ? "Sign in to this notebook"
            : transientOperation
              ? "Updating notebook"
              : "Connect to a SquillPad notebook"}
        </h1>
        {authentication ? (
          <>
            {passwordsRequired && (
              <p className="connection-intro">
                Passwords sent over plain HTTP are visible on the network. Use a trusted local
                network.
              </p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submitCredentials();
              }}
            >
              <label htmlFor="account-profile">Profile</label>
              <Dropdown
                id="account-profile"
                value={selectedProfile}
                onChange={selectProfile}
                disabled={
                  busy ||
                  authenticationStatus === undefined ||
                  (profiles.length === 0 && !canRegister)
                }
                placeholder={
                  authenticationStatus === undefined
                    ? "Loading profiles…"
                    : profiles.length === 0 && !canRegister
                      ? "No profiles available"
                      : "Select a profile"
                }
                options={[
                  ...profiles.map((profile) => ({ value: profile, label: profile })),
                  ...(canRegister ? [{ value: NEW_PROFILE, label: "New profile" }] : []),
                ]}
              />
              {authenticationStatus !== undefined && profiles.length === 0 && !canRegister && (
                <p className="field-fineprint">
                  Open an invitation from the host to create a profile.
                </p>
              )}
              {creating && (
                <>
                  <label htmlFor="account-username">Profile name</label>
                  <input
                    id="account-username"
                    aria-describedby="account-username-requirements"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    minLength={3}
                    maxLength={32}
                    value={newProfileName}
                    onChange={(event) => setNewProfileName(event.target.value)}
                    disabled={busy}
                  />
                  <p className="field-fineprint" id="account-username-requirements">
                    Use 3–32 letters, numbers, dots, underscores, or hyphens. Start with a letter or
                    number. Names are saved in lowercase.
                  </p>
                </>
              )}
              {passwordsRequired &&
                (creating || username !== "") &&
                (!passwordSetup || canRegister) && (
                  <>
                    <label htmlFor="account-password">
                      {passwordSetup ? "Choose a password" : "Password"}
                    </label>
                    <input
                      ref={passwordInput}
                      id="account-password"
                      type="password"
                      autoComplete={creating || passwordSetup ? "new-password" : "current-password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      disabled={busy}
                    />
                  </>
                )}
              <button type="submit" disabled={busy || !canSubmit}>
                {creating
                  ? "Create profile"
                  : passwordSetup
                    ? "Set password and sign in"
                    : "Sign in"}
              </button>
              {authenticationStatus?.username !== undefined && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    clearAccessToken();
                    location.reload();
                  }}
                >
                  Continue as {authenticationStatus.username}
                </button>
              )}
            </form>
            {authenticationStatus?.hostAuthorized && profiles.length > 0 && (
              <section className="account-management" aria-labelledby="accounts-title">
                <h2 id="accounts-title">Manage profiles</h2>
                {passwordsRequired && (
                  <>
                    <label htmlFor="new-account-password">New password for reset</label>
                    <input
                      id="new-account-password"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      disabled={busy}
                    />
                  </>
                )}
                {profiles.map((profile) => (
                  <div key={profile}>
                    <span>{profile}</span>
                    {passwordsRequired && (
                      <button
                        type="button"
                        disabled={busy || newPassword.length === 0}
                        onClick={() => void manageAccount("reset-password", profile)}
                      >
                        Reset password
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setPendingRemoval(profile)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </section>
            )}
          </>
        ) : transientOperation ? (
          <>
            <p className="connection-intro">
              A repository snapshot operation is still updating this notebook. The connection is
              temporary; retry after the update settles.
            </p>
            {error !== undefined && <p className="connection-error">{error}</p>}
            <button type="button" onClick={() => onRetry?.()} disabled={busy}>
              Retry opening notebook
            </button>
          </>
        ) : (
          <>
            <p className="connection-intro">
              Your space for notes, sketches, and ideas. Enter the authorized URL from your notebook
              host to open your workspace.
            </p>
            <p className="connection-guide-link">
              New to SquillPad? <a href="./docs.html">Read the getting-started guide</a>.
            </p>
            {error !== undefined && <p className="connection-error">{error}</p>}
            <form onSubmit={(event) => void connect(event)}>
              <label htmlFor="host-url">Authorized host URL</label>
              <input
                id="host-url"
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="http://192.168.1.20:4173/#access_token=…"
                value={hostUrl}
                onChange={(event) => setHostUrl(event.target.value)}
                disabled={busy}
              />
              <button type="submit" disabled={busy || hostUrl.trim().length === 0}>
                {busy ? "Checking host…" : "Connect"}
              </button>
            </form>
          </>
        )}
        {message !== undefined && (
          <p className="connection-error" role="alert">
            {message}
          </p>
        )}
      </section>
      <ConfirmationDialog
        open={pendingRemoval !== undefined}
        title={`Remove the account “${pendingRemoval ?? ""}”?`}
        description="Remove this profile from the notebook?"
        confirmLabel="Remove account"
        busy={busy}
        onCancel={() => setPendingRemoval(undefined)}
        onConfirm={() => {
          if (pendingRemoval === undefined) return;
          void manageAccount("remove-account", pendingRemoval).finally(() =>
            setPendingRemoval(undefined),
          );
        }}
      />
    </main>
  );
}
