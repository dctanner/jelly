import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { api, control } from "./api";
import { CUA_URL, type DesktopStatus } from "../shared/desktop";

export function DesktopConnection() {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    if (busy) return;
    async function load() {
      const id = ++revision.current;
      try {
        const next = await api<DesktopStatus>("/desktop");
        if (id === revision.current) {
          setStatus(next);
          if (!next.daemonRunning || !next.enabled) setTested(false);
        }
      } catch {
        if (id === revision.current) setStatus(null);
      }
    }
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      ++revision.current;
      clearInterval(timer);
    };
  }, [busy]);
  async function act(enabled?: boolean) {
    ++revision.current;
    setBusy(true);
    setTested(false);
    setError("");
    try {
      if (enabled === undefined) {
        await control("/desktop/test-cua", {});
        setTested(true);
      } else {
        setStatus(
          await control<DesktopStatus>("/desktop/settings", {
            provider: "cua",
            enabled,
          }),
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const linux = status?.platform === "linux";
  return (
    <section className="settings-section desktop-settings">
      <h3>Cua Driver</h3>
      {!status ? (
        <p role="status">Checking connection…</p>
      ) : (
        <>
          <div className="settings-group">
            <label className="settings-row desktop-toggle">
              <span>Let agents control the desktop</span>
              <input
                type="checkbox"
                role="switch"
                checked={status.enabled}
                disabled={busy || (!status.enabled && !status.installed)}
                onChange={(e) => void act(e.target.checked)}
              />
            </label>
            {status.enabled && status.installed && (
              <>
                <div className="settings-row" role="status">
                  <span>{linux ? "Dedicated desktop" : "Mac desktop"}</span>
                  <span className="row-value">
                    {busy
                      ? "Connecting…"
                      : status.daemonRunning
                        ? "Running"
                        : linux
                          ? "Starts on demand"
                          : "Offline"}
                  </span>
                </div>
                <button
                  className="settings-row"
                  type="button"
                  disabled={busy}
                  onClick={() => void act()}
                >
                  Test connection
                  {tested && <Check size={18} aria-label="Connected" />}
                </button>
              </>
            )}
          </div>
          <p className="settings-footnote">
            {linux
              ? "Jelly starts and restores its own desktop automatically. "
              : ""}
            All agents can see and interact with apps
            {linux ? " on that desktop" : " on this Mac"}. Screenshots and text
            may appear in chat. Changes save immediately.
          </p>
          {!status.platformSupported ? (
            <p>This host does not support desktop control.</p>
          ) : (
            (!status.installed || (!linux && !status.daemonRunning)) && (
              <a href={CUA_URL} target="_blank" rel="noreferrer">
                Set up Cua Driver
              </a>
            )
          )}
        </>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </section>
  );
}
