import { T, useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow } from "./settingsLayout";

export type CodexSetupMode = "managed" | "existing";

export function CodexSetupModeRow({
  mode,
  disabled,
  managedReason,
  onChange,
}: {
  readonly mode: CodexSetupMode;
  readonly disabled: boolean;
  readonly managedReason?: string | undefined;
  readonly onChange: (mode: CodexSetupMode) => void;
}) {
  const gt = useGT();
  const title = gt`Codex setup`;
  return (
    <SettingsRow
      title={title}
      description={
        mode === "managed"
          ? gt`Sign in with ChatGPT. T3 Code manages the runtime.`
          : gt`Use a Codex CLI on this environment.`
      }
      managed={managedReason}
      control={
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
      }
    />
  );
}
