import { useEffect, useRef, useState } from "react";
import { loadLinkedImage } from "../../data/projectFilesApi";
import { ImagePreviewDialog } from "../ui/ImagePreviewDialog";
import { useAgentStrings } from "./agentStrings";
import "./AgentImagePreview.css";

/** An image a message links to by local path; its text stays when the file cannot be read. */
export function AgentLinkedImage({
  projectId,
  path,
  alt,
}: {
  projectId: string;
  path: string;
  alt: string;
}) {
  const s = useAgentStrings().conversation;
  const [image, setImage] = useState<{ path: string; src: string | null }>();
  useEffect(() => {
    let live = true;
    loadLinkedImage(projectId, path).then(
      (src) => live && setImage({ path, src }),
      () => live && setImage({ path, src: null }),
    );
    return () => {
      live = false;
    };
  }, [path, projectId]);
  const src = image?.path === path ? image.src : null;
  if (!src) return <span title={path}>{alt || path}</span>;
  const name = alt || path.replace(/^.*[\\/]/, "");
  return (
    <AgentImagePreview
      src={src}
      name={name}
      label={s.previewAttachment(name)}
    />
  );
}

export function AgentImagePreview({
  src,
  name,
  label,
}: {
  src: string;
  name: string;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="agent-image-preview-trigger"
        aria-label={label}
        title={label}
        onClick={() => setOpen(true)}
      >
        <img src={src} alt="" />
      </button>
      {open ? (
        <ImagePreviewDialog
          src={src}
          name={name}
          onClose={() => setOpen(false)}
          returnFocusRef={triggerRef}
        />
      ) : null}
    </>
  );
}
