import type { MouseEvent, ReactNode } from "react";

export function ToolbarIconButton({
  label,
  onClick,
  children,
  pressed,
  className,
  onboarding,
}: {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  /** When set, marks the button as a toggle (aria-pressed). */
  pressed?: boolean;
  className?: string;
  /** Anchor id for the first-run tour. */
  onboarding?: string;
}) {
  return (
    <button
      type="button"
      className={className ? `chestnut-toolbar-icon-btn ${className}` : "chestnut-toolbar-icon-btn"}
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      data-tooltip={label}
      data-onboarding={onboarding}
    >
      {children}
    </button>
  );
}
