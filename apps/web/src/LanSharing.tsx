import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  DEFAULT_CLIENT_LIMIT,
  isClientLimit,
  MAX_CLIENT_LIMIT,
  MIN_CLIENT_LIMIT,
} from "@squillpad/synchronization";
import {
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "@squillpad/ui";

import { accessHeaders } from "./host-access";
import { ToggleSwitch } from "./ToggleSwitch";

interface Sharing {
  available?: boolean;
  enabled: boolean;
  defaultEnabled?: boolean;
  clientLimit?: number;
  connectedClients?: number;
  clientSlotsUsed?: number;
  connections: { url: string; qr: string }[];
}

type SharingStatus = "pending" | "enabled" | "disabled" | "unavailable" | "error";

export function LanSharing({
  detailsRef,
  host = false,
  onEnabledChange,
  refreshRevision,
}: {
  readonly detailsRef?: Ref<HTMLDetailsElement>;
  readonly host?: boolean;
  readonly refreshRevision?: number | undefined;
  readonly onEnabledChange?: (enabled: boolean | undefined) => void;
} = {}) {
  const [status, setStatus] = useState<SharingStatus>("pending");
  const [connections, setConnections] = useState<Sharing["connections"]>([]);
  const [visibleQrUrls, setVisibleQrUrls] = useState<ReadonlySet<string>>(new Set());
  const [defaultEnabled, setDefaultEnabled] = useState(true);
  const [configuredClientLimit, setConfiguredClientLimit] = useState(DEFAULT_CLIENT_LIMIT);
  const [clientLimitDraft, setClientLimitDraft] = useState(String(DEFAULT_CLIENT_LIMIT));
  const [clientSlotsUsed, setClientSlotsUsed] = useState(host ? 1 : 0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [copiedUrl, setCopiedUrl] = useState<string>();
  const clientLimitDraftDirtyRef = useRef(false);
  const copiedTimerRef = useRef<number>(undefined);
  const refreshSequence = useRef(0);
  const unavailable = status === "unavailable";

  const applySharing = useCallback(
    (next: Sharing) => {
      if (next.available === false) {
        setStatus("unavailable");
        onEnabledChange?.(false);
        return;
      }
      const nextClientLimit = isClientLimit(next.clientLimit)
        ? next.clientLimit
        : DEFAULT_CLIENT_LIMIT;
      const nextClientSlotsUsed = next.clientSlotsUsed ?? next.connectedClients ?? (host ? 1 : 0);
      setConnections((current) =>
        JSON.stringify(current) === JSON.stringify(next.connections ?? [])
          ? current
          : (next.connections ?? []),
      );
      setVisibleQrUrls((current) => {
        const availableUrls = new Set((next.connections ?? []).map(({ url }) => url));
        const remaining = [...current].filter((url) => availableUrls.has(url));
        return remaining.length === current.size ? current : new Set(remaining);
      });
      setDefaultEnabled(next.defaultEnabled ?? next.enabled);
      setConfiguredClientLimit(nextClientLimit);
      setClientSlotsUsed(nextClientSlotsUsed);
      if (!clientLimitDraftDirtyRef.current) setClientLimitDraft(String(nextClientLimit));
      setStatus(next.enabled ? "enabled" : "disabled");
      setActionError(undefined);
      onEnabledChange?.(next.enabled);
    },
    [host, onEnabledChange],
  );

  const refreshSharing = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    const response = await fetch("/api/sharing", {
      headers: accessHeaders(),
      cache: "no-store",
    });
    if (sequence !== refreshSequence.current) return;
    if (!response.ok) throw new Error("Sharing status request failed");
    const next = (await response.json()) as Sharing;
    if (sequence === refreshSequence.current) applySharing(next);
  }, [applySharing]);

  useEffect(() => {
    if (!host) {
      onEnabledChange?.(undefined);
      return;
    }
    if (busy) return;
    let cancelled = false;
    void refreshSharing().catch(() => {
      if (cancelled) return;
      setStatus((current) => (current === "pending" ? "error" : current));
      onEnabledChange?.(undefined);
    });
    return () => {
      cancelled = true;
      refreshSequence.current += 1;
    };
  }, [busy, host, onEnabledChange, refreshSharing, refreshRevision]);

  useEffect(() => () => window.clearTimeout(copiedTimerRef.current), []);

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedUrl(undefined), 1_600);
    } catch {
      setActionError("Could not copy the link. Open it and copy it from the address bar.");
    }
  };

  const enabled = status === "enabled";
  const statusLabel =
    status === "enabled"
      ? "on"
      : status === "disabled"
        ? "off"
        : status === "error"
          ? "unavailable"
          : "checking";
  // Visible on/off text doubles as the accessible name; other states add a short qualifier.
  const summaryLabel =
    status === "enabled" || status === "disabled"
      ? `LAN sharing ${statusLabel}`
      : `LAN sharing: ${statusLabel}`;

  const updateSharing = async (nextEnabled: boolean = !enabled) => {
    if (!host || busy || status === "pending" || status === "error") return;
    setBusy(true);
    try {
      const response = await fetch("/api/sharing", {
        method: "POST",
        headers: { ...accessHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!response.ok) throw new Error("Could not turn LAN sharing on or off. Try again.");
      applySharing((await response.json()) as Sharing);
    } catch (reason) {
      const message =
        reason instanceof Error
          ? reason.message
          : "Could not turn LAN sharing on or off. Try again.";
      void refreshSharing()
        .catch(() => undefined)
        .then(() => setActionError(message));
    } finally {
      setBusy(false);
    }
  };

  const updateDefault = async (nextDefaultEnabled: boolean = !defaultEnabled) => {
    if (!host || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/hierarchy/commands", {
        method: "POST",
        headers: { ...accessHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          action: "update-lan-sharing-default",
          enabled: nextDefaultEnabled,
        }),
      });
      if (!response.ok)
        throw new Error("Could not change whether LAN sharing turns on at start. Try again.");
      setDefaultEnabled(nextDefaultEnabled);
      setActionError(undefined);
    } catch (reason) {
      setActionError(
        reason instanceof Error
          ? reason.message
          : "Could not change whether LAN sharing turns on at start. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const updateClientLimit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!host || busy || status === "pending" || status === "error") return;
    const nextClientLimit = parseClientLimit(clientLimitDraft);
    if (nextClientLimit === undefined) {
      setActionError(
        `Enter a whole number from ${MIN_CLIENT_LIMIT} to ${MAX_CLIENT_LIMIT} for the connection limit`,
      );
      return;
    }
    if (nextClientLimit === configuredClientLimit) {
      clientLimitDraftDirtyRef.current = false;
      setClientLimitDraft(String(nextClientLimit));
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/sharing", {
        method: "POST",
        headers: { ...accessHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ clientLimit: nextClientLimit }),
      });
      if (!response.ok) throw new Error("Could not change the connection limit. Try again.");
      clientLimitDraftDirtyRef.current = false;
      applySharing((await response.json()) as Sharing);
    } catch (reason) {
      setActionError(
        reason instanceof Error
          ? reason.message
          : "Could not change the connection limit. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const parsedClientLimit = parseClientLimit(clientLimitDraft);
  const capacityFull = clientSlotsUsed >= configuredClientLimit;
  const capacitySentence = `${clientSlotsUsed} of ${configuredClientLimit} connections in use, including this host.`;
  const limitHelp = `Use a whole number from ${MIN_CLIENT_LIMIT} to ${MAX_CLIENT_LIMIT}. The limit returns to ${DEFAULT_CLIENT_LIMIT} when the host restarts.`;

  if (!host || unavailable) return null;

  return (
    <details
      ref={detailsRef}
      className={`lan-sharing lan-sharing--${status}`}
      aria-disabled={!host && !enabled}
      onToggle={(event) => {
        prepareAnimatedMenu(event.currentTarget);
        if (host && event.currentTarget.open) void refreshSharing().catch(() => undefined);
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
    >
      <summary
        className="save-status topbar-status-control lan-sharing__summary"
        aria-label={summaryLabel}
        title={
          enabled
            ? "Other devices on this network can open and edit this notebook. Show links and controls."
            : `LAN sharing is ${statusLabel}. Show sharing controls.`
        }
        onClick={(event) => {
          if (!host && !enabled) event.preventDefault();
          else prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        {status === "enabled" || status === "disabled" ? summaryLabel : "LAN sharing"}
      </summary>
      {(enabled || host) && status !== "pending" && status !== "error" && (
        <div className="lan-sharing__content" data-animated-menu>
          <header className="lan-sharing__header">
            <ToggleSwitch
              className="lan-sharing__toggle lan-sharing__toggle--primary"
              checked={enabled}
              disabled={busy}
              label="LAN sharing"
              title={
                enabled
                  ? "Stop other devices from editing. They become read-only after they reload."
                  : "Let devices on this network open and edit this notebook."
              }
              onChange={(checked) => void updateSharing(checked)}
            />
            {enabled ? (
              <p className="lan-sharing__status">
                Anyone with the link can edit.
                <span
                  className="lan-sharing__badge"
                  tabIndex={0}
                  title="The connection is unencrypted HTTP. Use only a trusted network unless you have set up HTTPS yourself."
                >
                  Trusted network only
                </span>
              </p>
            ) : (
              <p
                className="lan-sharing__status"
                title="You can keep editing here. Other devices stay read-only until you turn sharing on and they reload."
              >
                Other devices are read-only.
              </p>
            )}
          </header>
          {actionError !== undefined && (
            <p className="lan-sharing__error" role="alert">
              {actionError}
            </p>
          )}
          {enabled && connections.length > 0 && (
            <section className="lan-sharing__section" aria-labelledby="lan-sharing-links-title">
              <h3 className="lan-sharing__section-title" id="lan-sharing-links-title">
                Connect a device
              </h3>
              {connections.map(({ url, qr }, index) => {
                const qrId = `lan-sharing-qr-${index}`;
                const qrVisible = visibleQrUrls.has(url);
                const copied = copiedUrl === url;
                return (
                  <div className="lan-sharing__connection" key={url}>
                    <div className="lan-sharing__link-row">
                      <a
                        className="lan-sharing__url"
                        href={url}
                        referrerPolicy="no-referrer"
                        title="Open this link. It includes the access token that lets a device connect."
                      >
                        {linkHost(url)}
                      </a>
                      <button
                        type="button"
                        className="lan-sharing__icon-button lan-sharing__copy"
                        aria-label={copied ? "Link copied" : "Copy link"}
                        title={
                          copied ? "Link copied" : "Copy the full link, including its access token"
                        }
                        onClick={() => void copyUrl(url)}
                      >
                        {copied ? <CheckIcon /> : <CopyIcon />}
                      </button>
                      <button
                        type="button"
                        className={`lan-sharing__icon-button lan-sharing__qr-toggle${qrVisible ? " is-active" : ""}`}
                        aria-label={qrVisible ? "Hide QR code" : "Show QR code"}
                        title={
                          qrVisible ? "Hide QR code" : "Show a QR code to scan with another device"
                        }
                        aria-controls={qrId}
                        aria-expanded={qrVisible}
                        onClick={() =>
                          setVisibleQrUrls((current) => {
                            const next = new Set(current);
                            if (next.has(url)) next.delete(url);
                            else next.add(url);
                            return next;
                          })
                        }
                      >
                        <QrIcon />
                      </button>
                    </div>
                    {qrVisible && (
                      <img
                        id={qrId}
                        className="lan-sharing__qr"
                        src={qr}
                        width="240"
                        height="240"
                        alt="Scan to connect to this shared notebook"
                      />
                    )}
                  </div>
                );
              })}
            </section>
          )}
          <section
            className="lan-sharing__section lan-sharing__client-limit"
            aria-labelledby="lan-sharing-capacity-title"
          >
            <div className="lan-sharing__section-heading">
              <h3 className="lan-sharing__section-title" id="lan-sharing-capacity-title">
                Connections
              </h3>
              <span
                className={`lan-sharing__capacity${capacityFull ? " is-full" : ""}`}
                role="status"
                title={capacitySentence}
              >
                <span className="visually-hidden">{capacitySentence}</span>
                <span aria-hidden="true">
                  {clientSlotsUsed} / {configuredClientLimit}
                </span>
              </span>
            </div>
            <div
              className="lan-sharing__meter"
              aria-hidden="true"
              title={capacitySentence}
              style={{
                ["--lan-sharing-usage" as string]: `${Math.min(100, (clientSlotsUsed / configuredClientLimit) * 100)}%`,
              }}
            >
              <span className={capacityFull ? "is-full" : undefined} />
            </div>
            {capacityFull && (
              <p className="lan-sharing__note">
                Full. New devices wait until one disconnects or you raise the limit.
              </p>
            )}
            <form
              className="lan-sharing__limit-form"
              onSubmit={(event) => void updateClientLimit(event)}
            >
              <label htmlFor="lan-sharing-client-limit" title={limitHelp}>
                Limit
              </label>
              <input
                id="lan-sharing-client-limit"
                type="number"
                inputMode="numeric"
                min={MIN_CLIENT_LIMIT}
                max={MAX_CLIENT_LIMIT}
                step="1"
                required
                value={clientLimitDraft}
                aria-label="Maximum connections (including host)"
                aria-invalid={clientLimitDraft.length > 0 && parsedClientLimit === undefined}
                aria-describedby="lan-sharing-client-limit-help"
                title={`Maximum connections, including this host. ${limitHelp}`}
                disabled={busy}
                onChange={(event) => {
                  clientLimitDraftDirtyRef.current = true;
                  setClientLimitDraft(event.target.value);
                  setActionError(undefined);
                }}
              />
              <button
                type="submit"
                title="Apply the new connection limit"
                disabled={busy || parsedClientLimit === configuredClientLimit}
              >
                Apply
              </button>
              <span hidden id="lan-sharing-client-limit-help">
                {limitHelp}
              </span>
            </form>
          </section>
          <footer className="lan-sharing__footer">
            <ToggleSwitch
              className="lan-sharing__toggle"
              checked={defaultEnabled}
              disabled={busy}
              label="Turn on when the host starts"
              title="Choose whether LAN sharing is on the next time the host starts."
              onChange={(checked) => void updateDefault(checked)}
            />
          </footer>
        </div>
      )}
    </details>
  );
}

/** Shows the address a person can recognize; the full link with its token stays in the href. */
function linkHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function LanSharingIcon({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      className="lan-sharing__glyph"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {children}
    </svg>
  );
}

function CopyIcon() {
  return (
    <LanSharingIcon>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
    </LanSharingIcon>
  );
}

function CheckIcon() {
  return (
    <LanSharingIcon>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </LanSharingIcon>
  );
}

function QrIcon() {
  return (
    <LanSharingIcon>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2" />
    </LanSharingIcon>
  );
}

function parseClientLimit(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  return isClientLimit(parsed) ? parsed : undefined;
}
