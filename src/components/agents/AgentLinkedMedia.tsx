import { AudioLines, CirclePlay, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { loadLinkedMedia } from "../../data/projectFilesApi";
import { projectFileError } from "../../domain/projectFiles";
import { useFileDropTarget } from "../../hooks/useFileDropTarget";
import { Button } from "../ui/Button";
import { DialogOverlay, DialogSurface } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { useDismissibleLayer } from "../ui/useDismissibleLayer";
import { useAgentStrings } from "./agentStrings";
import { formatOperationError } from "./operationError";
import "./AgentLinkedMedia.css";

/** `is_playable` in `project_files/media.rs` lists the same extensions. A Map: `x.constructor` must not match. */
const MEDIA_TYPES = new Map([
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
]);

export const linkedMediaType = (path: string) =>
  MEDIA_TYPES.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase());

type Playback = "loading" | { src: string } | { error: string };

/** A video or sound a message links to by local path, loaded on click since the whole file stays in memory. */
export function AgentLinkedMedia({
  projectId,
  path,
  type,
  text,
}: {
  projectId: string;
  path: string;
  type: string;
  text: string;
}) {
  const s = useAgentStrings();
  const name = text || path.replace(/^.*[\\/]/, "");
  const video = type.startsWith("video/");
  const Icon = video ? CirclePlay : AudioLines;
  const Player = video ? "video" : "audio";
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const surfaceRef = useDismissibleLayer<HTMLElement>(!!playback, close);
  // React events cross the portal: a file dropped on the viewer must not reach the conversation behind it.
  const refusedDrop = useFileDropTarget(
    () => false,
    () => {},
  );
  // A slow read may finish after closing and reopening the same link.
  const active = useRef<{ src?: string }>(undefined);
  useEffect(() => release, []);

  function release() {
    if (active.current?.src) URL.revokeObjectURL(active.current.src);
    active.current = undefined;
  }

  function close() {
    release();
    setPlayback(null);
  }

  /** Call before `control` unmounts, or its focus falls to the page behind the viewer. */
  function handFocusToClose(control: Element) {
    if (document.activeElement === control) closeRef.current?.focus();
  }

  async function load() {
    if (active.current) return;
    const request: { src?: string } = {};
    active.current = request;
    setPlayback("loading");
    try {
      const bytes = await loadLinkedMedia(projectId, path);
      if (active.current !== request) return;
      request.src = URL.createObjectURL(new Blob([bytes], { type }));
      setPlayback({ src: request.src });
    } catch (reason) {
      if (active.current !== request) return;
      release();
      const { code, message } = projectFileError(reason);
      setPlayback({
        error: formatOperationError(s, { message, fileCode: code }),
      });
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="agent-linked-media-play"
        aria-label={s.conversation.playMedia(name)}
        aria-haspopup="dialog"
        title={path}
        onClick={() => void load()}
      >
        <Icon size="1.15em" aria-hidden="true" />
        <span>{name}</span>
      </button>
      {playback &&
        createPortal(
          <DialogOverlay
            {...refusedDrop.handlers}
            onPointerDown={(event) => {
              if (event.target !== event.currentTarget) return;
              // Don't let the ensuing mouse down undo focus restoration.
              event.preventDefault();
              close();
            }}
          >
            <DialogSurface
              ref={surfaceRef}
              className="agent-media-dialog"
              aria-label={name}
              returnFocusRef={triggerRef}
            >
              <header>
                <span title={path}>{name}</span>
                <IconButton
                  ref={closeRef}
                  aria-label={s.dismiss}
                  title={s.dismiss}
                  onClick={close}
                  onKeyDown={(event) => {
                    // The browser then steps back from the end into the last native control.
                    if (event.key === "Tab" && event.shiftKey)
                      endRef.current?.focus();
                  }}
                >
                  <X />
                </IconButton>
              </header>
              {playback === "loading" ? (
                <div className="agent-media-status" aria-busy="true">
                  <LoaderCircle className="app-loading-spinner" />
                </div>
              ) : "error" in playback ? (
                <div className="agent-media-status">
                  <span role="alert">{playback.error}</span>
                  <Button
                    size="small"
                    onClick={(event) => {
                      handFocusToClose(event.currentTarget);
                      void load();
                    }}
                  >
                    {s.retry}
                  </Button>
                </div>
              ) : (
                <>
                  <Player
                    src={playback.src}
                    aria-label={name}
                    tabIndex={0}
                    controls
                    autoPlay
                    playsInline
                    onError={(event: SyntheticEvent<HTMLMediaElement>) => {
                      handFocusToClose(event.currentTarget);
                      release();
                      setPlayback({ error: s.conversation.mediaUnplayable });
                    }}
                  />
                  {/* Native controls all report the player as focused. This last tab stop keeps
                      DialogSurface from looping before they were visited, and loops after them. */}
                  <div
                    ref={endRef}
                    tabIndex={0}
                    onFocus={(event) => {
                      if (event.relatedTarget !== closeRef.current)
                        closeRef.current?.focus();
                    }}
                  />
                </>
              )}
            </DialogSurface>
          </DialogOverlay>,
          document.body,
        )}
    </>
  );
}
