import { convertFileSrc } from "@tauri-apps/api/core";
import { useMemo, type ComponentProps } from "react";
import type { DesignFrame } from "../../domain/design";
import { designFrameDocument } from "../../domain/designFrameDocument";
import { useTheme } from "../../theme/ThemeProvider";
import pickerUrl from "./framePicker.js?url&no-inline";

const picker = new URL(pickerUrl, location.href).href;

export function DesignFrameView({
  frame: { boardId, html, title },
  interactive = false,
  ...props
}: Omit<ComponentProps<"iframe">, "src" | "srcDoc" | "sandbox" | "title"> & {
  frame: DesignFrame;
  interactive?: boolean;
}) {
  const { theme } = useTheme();
  const document = useMemo(() => {
    const assets = html.includes("soreno-asset:")
      ? `${convertFileSrc(boardId, "design-media")}/`
      : "";
    return designFrameDocument(html, picker, theme, interactive, assets);
  }, [boardId, html, theme, interactive]);
  return (
    <iframe
      {...props}
      title={title}
      sandbox={interactive ? "allow-scripts allow-forms" : "allow-scripts"}
      srcDoc={document}
    />
  );
}
