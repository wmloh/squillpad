import { useLayoutEffect, useState } from "react";

const openModals = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]:modal")];

/**
 * A portal container kept above everything else on the page while `shown`, without taking focus.
 * The top layer covers menus, but a modal dialog or native fullscreen makes everything outside
 * it inert, so the container moves into the newest one and back out when that closes.
 */
export function useTopLayerHost(shown: boolean, className: string) {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = className;
    element.popover = "manual";
    return element;
  });
  const [insideModal, setInsideModal] = useState(false);
  useLayoutEffect(() => {
    if (!shown) return;
    let newest: HTMLDialogElement | undefined;
    const raise = () => {
      const modals = openModals();
      const modal = newest !== undefined && modals.includes(newest) ? newest : modals.at(-1);
      const parent = modal ?? document.fullscreenElement ?? document.body;
      if (host.parentElement !== parent) parent.append(host);
      if (typeof host.showPopover === "function") {
        // Showing it again moves it above a dialog or fullscreen element opened since.
        if (host.matches(":popover-open")) host.hidePopover();
        host.showPopover();
      }
      setInsideModal(modal !== undefined);
    };
    raise();
    const observer = new MutationObserver((records) => {
      const dialogs = records.flatMap(({ type, target }) =>
        type === "attributes" && target instanceof HTMLDialogElement ? [target] : [],
      );
      newest = dialogs.filter((dialog) => dialog.matches(":modal")).at(-1) ?? newest;
      // A dialog can also leave the page without closing, taking the container with it.
      if (dialogs.length > 0 || !host.isConnected) raise();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    document.addEventListener("fullscreenchange", raise);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", raise);
      host.remove();
    };
  }, [host, shown]);
  return { host, insideModal };
}
