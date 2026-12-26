import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { api, control } from "./api";
import {
  CUA_URL,
  PEEKABOO_INSTALL,
  PEEKABOO_URL,
  type DesktopStatus,
} from "../shared/desktop";

const providers = { cua: "Cua Driver", peekaboo: "Peekaboo" };

export function DesktopConnection() {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    if (busy) return;
    const id = ++revision.current;
    async function load() {
      try {
        const next = await api<DesktopStatus>("/desktop");
        if (id === revision.current) setStatus(next);
      } catch {
        if (id === revision.current)
          setError("Could not check desktop status.");
      }
    }
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => {
      ++revision.current;
      clearInterval(timer);
    };
  }, [busy]);
  async function act(path: string, body: Record<string, unknown> = {}) {
    ++revision.current;
    setBusy(true);
    setTested(false);
    setError("");
    try {
      if (path === "test-cua") {
        await control("/desktop/test-cua", {});
        setTested(true);
      } else {
        setStatus(await control<DesktopStatus>(`/desktop/${path}`, body));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const cua = status?.provider === "cua";
  return (
    <section className="settings-section desktop-settings">
      <h3>Native desktop provider</h3>
      {status ? (
        <>
          <div className="settings-group">
            {(["cua", "peekaboo"] as const).map((provider) => (
              <button
                type="button"
                className="settings-row"
                key={provider}
                aria-pressed={status.provider === provider}
                disabled={
                  busy ||
                  (provider === "peekaboo" && status.platform !== "darwin")
                }
                onClick={() => {
                  if (provider !== status.provider)
                    void act("settings", { provider, enabled: false });
                }}
              >
                <span>
                  {providers[provider]}
                  {provider === "peekaboo" && " (Mac only)"}
                </span>
                {status.provider === provider && (
                  <Check size={18} aria-hidden />
                )}
              </button>
            ))}
          </div>
          <div className="settings-group">
            <label className="settings-row desktop-toggle">
              <span>Let agents control this computer</span>
              <input
                type="checkbox"
                role="switch"
                checked={status.enabled}
                disabled={busy || (!status.enabled && !status.installed)}
                onChange={(e) =>
                  void act("settings", {
                    provider: status.provider,
                    enabled: e.target.checked,
                  })
                }
              />
            </label>
          </div>
          <p className="settings-footnote">
            All agents can read, capture and interact with apps on the Jelly
            host. Changes save immediately. Switching providers turns access
            off. Start a new run after enabling.
          </p>
          {!status.platformSupported ? (
            <p className="settings-footnote">
              This provider does not support the Jelly host’s operating system.
            </p>
          ) : status.installed ? (
            <div className="settings-group" aria-live="polite">
              <div className="settings-row">
                <span>{providers[status.provider]}</span>
                <span className="row-value">
                  {status.version ?? "Installed"}
                </span>
              </div>
              {cua && (
                <div className="settings-row">
                  <span>Daemon</span>
                  <span className="row-value">
                    {status.daemonRunning ? "Running" : "Unavailable"}
                  </span>
                </div>
              )}
              {cua && status.enabled && (
                <button
                  type="button"
                  className="settings-row"
                  disabled={busy}
                  onClick={() => void act("test-cua")}
                >
                  Test connection
                  {tested && status.daemonRunning && (
                    <span className="row-value">Driver responded</span>
                  )}
                </button>
              )}
              {status.permissions.map((permission) => (
                <div className="settings-row" key={permission.name}>
                  <span>{permission.name}</span>
                  <span className="row-value">
                    {permission.granted ? (
                      <Check size={16} aria-label="Granted" />
                    ) : (
                      <X size={16} aria-label="Missing" />
                    )}
                  </span>
                </div>
              ))}
              {!cua && status.permissions.some((p) => !p.granted) && (
                <button
                  type="button"
                  className="settings-row"
                  disabled={busy}
                  onClick={() => void act("permissions")}
                >
                  Grant permissions…
                </button>
              )}
            </div>
          ) : (
            !cua && (
              <div className="settings-description">
                <p>Install Peekaboo:</p>
                <pre className="desktop-install">
                  <code>{PEEKABOO_INSTALL}</code>
                </pre>
                <a href={PEEKABOO_URL} target="_blank" rel="noreferrer">
                  More about Peekaboo
                </a>
              </div>
            )
          )}
          {cua && status.platformSupported && (
            <div className="settings-description">
              {!status.daemonRunning && (
                <p>
                  {!status.installed &&
                    "Install Cua Driver on the Jelly host. "}
                  Run <code>cua-driver serve</code> in your desktop session.
                </p>
              )}
              <p>
                Check permissions with <code>cua-driver doctor</code>.{" "}
                {status.platform === "linux" &&
                  "On Wayland, the default driver can only see XWayland apps."}
              </p>
              <a href={CUA_URL} target="_blank" rel="noreferrer">
                Cua Driver setup guide
              </a>
            </div>
          )}
        </>
      ) : (
        !error && <p role="status">Checking…</p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
