import type { ButtonHTMLAttributes, CSSProperties } from "react";
import "./ColorSwatch.css";

type ColorSwatchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> & {
  color: string;
  selected: boolean;
};

export function ColorSwatch({
  className,
  color,
  selected,
  style,
  type = "button",
  ...props
}: ColorSwatchProps) {
  return (
    <button
      aria-pressed={selected}
      className={["app-color-swatch", className].filter(Boolean).join(" ")}
      style={{ "--swatch-color": color, ...style } as CSSProperties}
      type={type}
      {...props}
    />
  );
}
