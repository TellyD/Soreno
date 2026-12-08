import { Copy, X } from "lucide-react";
import { useId, useMemo, type RefObject } from "react";
import { createPortal } from "react-dom";
import { encode } from "uqr";
import { writeClipboardText } from "../../data/clipboard";
import { notifyError, notifyInfo } from "../../notifications";
import { DialogOverlay, DialogSurface } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import "../ui/ConfirmationDialog.css";
import { useDismissibleLayer } from "../ui/useDismissibleLayer";
import { useAgentStrings } from "./agentStrings";
import "./ServiceQrDialog.css";

type ServiceQrDialogProps = {
  label: string;
  context?: string;
  url: string;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function ServiceQrDialog({
  label,
  context,
  url,
  onClose,
  returnFocusRef,
}: ServiceQrDialogProps) {
  const s = useAgentStrings();
  const titleId = useId();
  const surfaceRef = useDismissibleLayer<HTMLElement>(true, onClose);
  const qr = useMemo(() => {
    try {
      const { data, size } = encode(url, { border: 0 });
      const path = data
        .flatMap((row, y) =>
          row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")),
        )
        .join("");
      return { path, size };
    } catch {
      // uqr throws a RangeError past a QR code's capacity.
      return null;
    }
  }, [url]);

  async function copy() {
    const key = "service-url:copy";
    try {
      await writeClipboardText(url);
      notifyInfo(s.serviceUrlCopied, { key });
    } catch {
      notifyError(s.serviceUrlCopyError, { key });
    }
  }

  return createPortal(
    <DialogOverlay className="confirmation-dialog-overlay">
      <DialogSurface
        ref={surfaceRef}
        className="confirmation-dialog service-qr-dialog"
        returnFocusRef={returnFocusRef}
        aria-labelledby={titleId}
      >
        <header className="confirmation-dialog-header">
          <h2 id={titleId}>{context ? `${label} · ${context}` : label}</h2>
          <IconButton
            autoFocus
            aria-label={s.serviceQrClose}
            title={s.serviceQrClose}
            className="confirmation-dialog-close"
            onClick={onClose}
          >
            <X />
          </IconButton>
        </header>
        <div className="service-qr-body">
          {qr ? (
            <div className="service-qr-code">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                shapeRendering="crispEdges"
                role="img"
                aria-label={s.serviceQrCode(url)}
              >
                <path d={qr.path} />
              </svg>
            </div>
          ) : (
            <p role="alert">{s.serviceQrTooLong}</p>
          )}
          <div className="service-qr-url">
            <code title={url}>{url}</code>
            <IconButton
              size="small"
              aria-label={s.copyServiceUrl}
              title={s.copyServiceUrl}
              onClick={() => void copy()}
            >
              <Copy />
            </IconButton>
          </div>
          {qr && <p>{s.serviceQrHint}</p>}
        </div>
      </DialogSurface>
    </DialogOverlay>,
    document.body,
  );
}
