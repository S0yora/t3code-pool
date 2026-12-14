import { T, useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow } from "./settingsLayout";

export type CodexSetupMode = "managed" | "existing";

export function CodexSetupModeRow({
  mode,
  disabled,
  managedReason,
  compact = false,
  onChange,
}: {
  readonly mode: CodexSetupMode;
  readonly disabled: boolean;
  readonly managedReason?: string | undefined;
  readonly compact?: boolean;
  readonly onChange: (mode: CodexSetupMode) => void;
}) {
  const gt = useGT();
  const title = gt`Codex setup`;
  const description =
    mode === "managed"
      ? gt`Sign in with ChatGPT. T3 Code manages the runtime.`
      : gt`Use a Codex CLI on this environment.`;
  const control = (
    <ToggleGroup
      aria-label={title}
      value={[mode]}
      disabled={disabled || managedReason !== undefined}
      onValueChange={([next]) => {
        if (next === "managed" || next === "existing") onChange(next);
      }}
    >
      <Toggle value="managed">
        <T>Managed</T>
      </Toggle>
      <Toggle value="existing">
        <T>Existing CLI</T>
      </Toggle>
    </ToggleGroup>
  );
  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <div>
          <div className="text-sm font-medium text-foreground">{title}</div>
          <div className="mt-1 text-xs text-muted-foreground max-sm:sr-only">{description}</div>
        </div>
        {control}
      </div>
    );
  }
  return (
    <SettingsRow
      title={title}
      description={description}
      managed={managedReason}
      control={control}
    />
  );
}
