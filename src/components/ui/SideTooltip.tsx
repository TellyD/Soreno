import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";
import "./SideTooltip.css";

export function SideTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="side-tooltip-positioner"
          side="right"
          sideOffset={8}
          collisionPadding={8}
        >
          <Tooltip.Popup className="side-tooltip" role="tooltip">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
