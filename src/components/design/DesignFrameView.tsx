import { convertFileSrc } from "@tauri-apps/api/core";
import { useMemo, type ComponentProps } from "react";
import type { DesignFrame } from "../../domain/design";
import { designFrameDocument } from "../../domain/designFrameDocument";
import { useTheme } from "../../theme/ThemeProvider";
import pickerUrl from "./framePicker.js?url&no-inline";
import blocksUrl from "./frameBlocks.js?url&no-inline";

const picker = new URL(pickerUrl, location.href).href;
const blockEditor = new URL(blocksUrl, location.href).href;

export function DesignFrameView({
  frame: { boardId, html, title },
  interactive = false,
  editingBlocks = false,
  ...props
}: Omit<ComponentProps<"iframe">, "src" | "srcDoc" | "sandbox" | "title"> & {
  frame: DesignFrame;
  interactive?: boolean;
  editingBlocks?: boolean;
}) {
  const { theme } = useTheme();
  // One token per document: every new srcDoc opens a new block session.
  const blocks = useMemo(
    () =>
      editingBlocks
        ? { url: blockEditor, token: crypto.randomUUID() }
        : undefined,
    [editingBlocks, boardId, html, theme],
  );
  const document = useMemo(() => {
    const assets = html.includes("soreno-asset:")
      ? `${convertFileSrc(boardId, "design-media")}/`
      : "";
    return designFrameDocument(
      html,
      picker,
      theme,
      interactive,
      assets,
      blocks,
    );
  }, [boardId, html, theme, interactive, blocks]);
  return (
    <iframe
      {...props}
      title={title}
      data-block-token={blocks?.token}
      sandbox={interactive ? "allow-scripts allow-forms" : "allow-scripts"}
      srcDoc={document}
    />
  );
}
