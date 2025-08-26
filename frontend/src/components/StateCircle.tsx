import React from "react";

export type UiState =
  | "idle"
  | "connecting"
  | "listening"
  | "processing"
  | "speaking"
  | "error";

export default function StateCircle({
  state,
  label,
  onToggle,
}: {
  state: UiState;
  label: string;
  onToggle: () => void;
}) {
  return (
    <div
      className={`vc-circle ${cls(state)}`}
      role="button"
      tabIndex={0}
      aria-pressed={state !== "idle" && state !== "error"}
      aria-label="Toggle voice chat"
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <span className="vc-circle-label">{label}</span>
    </div>
  );
}

function cls(s: UiState) {
  if (s === "idle") return "vc-idle";
  if (s === "connecting") return "vc-processing";
  if (s === "listening") return "vc-listening";
  if (s === "processing") return "vc-processing";
  if (s === "speaking") return "vc-speaking";
  return "vc-error";
}
