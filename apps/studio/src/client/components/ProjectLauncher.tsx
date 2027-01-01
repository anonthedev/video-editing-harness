import { useRef, useState } from "react";
import { studioApi } from "../api.js";
import { useStudioStore } from "../store.js";
import { formatShortDuration } from "../timecode.js";
import {
  ActivityIcon,
  FilmIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  SpinnerIcon,
  UploadIcon,
  XIcon,
} from "./Icons.js";

export function ProjectLauncher({
  onOpenDoctor,
}: {
  onOpenDoctor: () => void;
}) {
  const launcherState = useStudioStore((s) => s.launcherState);
  const enterWorkspaceState = useStudioStore((s) => s.enterWorkspaceState);
  const refreshLauncher = useStudioStore((s) => s.refreshLauncher);
  const setToast = useStudioStore((s) => s.setToast);

  const [newName, setNewName] = useState("");
  const [openPath, setOpenPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreateFolder = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await studioApi.createLauncherProject(newName.trim());
      enterWorkspaceState(res.state);
      setToast({
        kind: "success",
        text: `Created project "${newName.trim()}".`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPath = async (targetPath: string) => {
    if (!targetPath.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await studioApi.openLauncherProject(targetPath.trim());
      enterWorkspaceState(res.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDropNewProject = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      const res = await studioApi.uploadNewLauncherProject(
        files,
        newName.trim() || undefined,
      );
      enterWorkspaceState(res.state);
      setToast({
        kind: "success",
        text: `Created project with ${files.length} source file${files.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveRecent = async (workspaceDir: string) => {
    try {
      await studioApi.removeRecentProject(workspaceDir);
      await refreshLauncher();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const projects = launcherState?.projects ?? [];

  return (
    <div className="shilp-launcher">
      <header className="shilp-topbar">
        <div className="shilp-topbar-group shilp-topbar-left">
          <span className="shilp-wordmark">
            <FilmIcon size={13} />
            <span>shilp</span>
          </span>
          <span className="shilp-topbar-sep">/</span>
          <span className="shilp-muted" style={{ fontSize: 12.5 }}>
            Projects
          </span>
        </div>

        <div className="shilp-topbar-center" />

        <div className="shilp-topbar-group shilp-topbar-right">
          <button
            type="button"
            className="shilp-btn shilp-btn--ghost shilp-btn--sm"
            onClick={onOpenDoctor}
          >
            <ActivityIcon size={13} />
            <span>System Health</span>
          </button>
        </div>
      </header>

      <main className="shilp-launcher-body">
        <div className="shilp-launcher-inner">
          <div className="shilp-launcher-hero">
            <div>
              <h1 className="shilp-launcher-title">Projects</h1>
              <p className="shilp-launcher-sub">
                Drop footage to start a new local workspace, create an empty
                project folder, or resume an existing edit.
              </p>
            </div>
            {launcherState?.defaultParentDir && (
              <div
                className="shilp-launcher-cwd shilp-mono"
                title={launcherState.defaultParentDir}
              >
                <FolderIcon size={12} />
                <span>{launcherState.defaultParentDir}</span>
              </div>
            )}
          </div>

          {error && <div className="shilp-error-banner">{error}</div>}

          <section className="shilp-launcher-surface">
            <div className="shilp-launcher-controls">
              <form
                className="shilp-launcher-form"
                onSubmit={(e) => void handleCreateFolder(e)}
              >
                <input
                  className="shilp-input"
                  style={{ flex: 1 }}
                  placeholder="New project name (e.g. product-launch-reel)"
                  aria-label="New project folder name"
                  value={newName}
                  disabled={busy}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <button
                  type="submit"
                  className="shilp-btn shilp-btn--primary"
                  disabled={busy || !newName.trim()}
                >
                  {busy ? <SpinnerIcon size={12} /> : <PlusIcon size={12} />}
                  <span>Create</span>
                </button>
              </form>

              <div className="shilp-launcher-form">
                <input
                  className="shilp-input shilp-mono"
                  style={{ flex: 1, fontSize: 12 }}
                  placeholder="Open path: /path/to/video.mp4 or ./project.shilp"
                  aria-label="Open existing video or workspace path"
                  value={openPath}
                  disabled={busy}
                  onChange={(e) => setOpenPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      void handleOpenPath(openPath);
                    }
                  }}
                />
                <button
                  type="button"
                  className="shilp-btn"
                  disabled={busy || !openPath.trim()}
                  onClick={() => void handleOpenPath(openPath)}
                >
                  Open
                </button>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleDropNewProject(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <div
              className={`shilp-launcher-drop ${dragOver ? "shilp-launcher-drop--active" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files?.length) {
                  void handleDropNewProject(e.dataTransfer.files);
                }
              }}
            >
              <UploadIcon size={16} className="shilp-muted" />
              <div className="shilp-launcher-drop-copy">
                <strong>Drop videos or audio to start immediately</strong>
                <span className="shilp-muted">
                  Creates a local workspace and copies files into{" "}
                  <code>sources/</code>.
                </span>
              </div>
              <button
                type="button"
                className="shilp-btn shilp-btn--sm"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                Choose files
              </button>
            </div>
          </section>

          <section className="shilp-launcher-projects">
            <div className="shilp-launcher-section-head">
              <span className="shilp-section-label">
                Workspaces ({projects.length})
              </span>
              <button
                type="button"
                className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                disabled={busy}
                onClick={() => void refreshLauncher()}
              >
                <RefreshIcon size={11} />
                <span>Refresh</span>
              </button>
            </div>

            {projects.length === 0 ? (
              <div className="shilp-empty" style={{ padding: "36px 16px" }}>
                <strong>No projects yet</strong>
                <span>
                  Drop footage above or create a named project folder to begin.
                </span>
              </div>
            ) : (
              <div className="shilp-project-table">
                {projects.map((proj) => (
                  <div key={proj.workspaceDir} className="shilp-project-row">
                    <button
                      type="button"
                      className="shilp-project-main"
                      disabled={busy}
                      onClick={() => void handleOpenPath(proj.workspaceDir)}
                    >
                      <div className="shilp-project-top">
                        <span className="shilp-project-name">{proj.name}</span>
                        {proj.isEmpty ? (
                          <span className="shilp-chip">
                            Empty
                            {proj.clipCount > 0 ? ` · ${proj.clipCount}c` : ""}
                          </span>
                        ) : (
                          <span className="shilp-chip">
                            {proj.headId ?? "v0"} · {proj.versionCount}v
                          </span>
                        )}
                        <span className="shilp-project-meta shilp-mono">
                          {proj.durationMs > 0
                            ? formatShortDuration(proj.durationMs)
                            : "—"}
                          {proj.width && proj.height
                            ? ` · ${proj.width}×${proj.height}`
                            : ""}
                        </span>
                      </div>
                      <div
                        className="shilp-project-path shilp-mono"
                        title={proj.workspaceDir}
                      >
                        {proj.workspaceDir}
                      </div>
                    </button>

                    {proj.source === "recent" && (
                      <button
                        type="button"
                        className="shilp-icon-btn shilp-project-remove"
                        title="Remove from recent list (keeps files on disk)"
                        aria-label={`Remove ${proj.name} from recents`}
                        onClick={() =>
                          void handleRemoveRecent(proj.workspaceDir)
                        }
                      >
                        <XIcon size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
