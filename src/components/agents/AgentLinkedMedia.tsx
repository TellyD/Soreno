import { LoaderCircle, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { loadLinkedMedia } from "../../data/projectFilesApi";
import { projectFileError } from "../../domain/projectFiles";
import { Button } from "../ui/Button";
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

// Removing the focused play button drops focus on the body: the player takes it back, never from the composer.
const focusPlayer = (player: HTMLMediaElement | null) => {
  if (document.activeElement === document.body)
    player?.focus({ preventScroll: true });
};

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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [src, setSrc] = useState<string>();
  // Owns the URL from its creation: an unmount can come before React commits `src`.
  const url = useRef<string>(undefined);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      revoke();
    };
  }, []);

  function revoke() {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = undefined;
  }

  const name = text || path.replace(/^.*[\\/]/, "");

  async function load() {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const bytes = await loadLinkedMedia(projectId, path);
      if (!live.current) return;
      url.current = URL.createObjectURL(new Blob([bytes], { type }));
      setSrc(url.current);
    } catch (reason) {
      const { code, message } = projectFileError(reason);
      setError(formatOperationError(s, { message, fileCode: code }));
    }
    setLoading(false);
  }

  if (src) {
    const Player = type.startsWith("video/") ? "video" : "audio";
    return (
      <Player
        ref={focusPlayer}
        className="agent-linked-media"
        src={src}
        aria-label={name}
        title={path}
        controls
        autoPlay
        onError={() => {
          revoke();
          setSrc(undefined);
          setError(s.conversation.mediaUnplayable);
        }}
      />
    );
  }
  return (
    <>
      <Button
        size="small"
        className="agent-linked-media-play"
        aria-label={s.conversation.playMedia(name)}
        aria-busy={loading}
        title={path}
        startIcon={
          loading ? <LoaderCircle className="app-loading-spinner" /> : <Play />
        }
        onClick={() => void load()}
      >
        <span>{name}</span>
      </Button>
      {error ? (
        <span className="agent-linked-media-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}
