import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

export function Icon({ icon, size = 20, stroke = 1.7, className = "" }: {
  icon: IconSvgElement;
  size?: number;
  stroke?: number;
  className?: string;
}) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={stroke}
    className={`icon ${className}`} color="currentColor" aria-hidden="true" />;
}
