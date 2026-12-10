import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ComponentPropsWithoutRef } from "react";
import "./Switch.css";

type SwitchProps = ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>;

export function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      className={["app-switch", className].filter(Boolean).join(" ")}
      {...props}
    >
      <SwitchPrimitive.Thumb className="app-switch-thumb" />
    </SwitchPrimitive.Root>
  );
}
