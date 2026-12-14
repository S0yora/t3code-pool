import { useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import type { ProviderAccountProfile } from "./providerAccountProfile";

export function ProviderAccountProfileRow({
  profile,
  enabled,
  disabled,
  onChange,
}: {
  readonly profile: ProviderAccountProfile;
  readonly enabled: boolean;
  readonly disabled: boolean;
  readonly onChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const title = gt`Separate sign-in`;
  return (
    <SettingsRow
      title={title}
      description={
        enabled
          ? profile.key === "shadowHomePath"
            ? gt`Shares Codex sessions, not the CLI sign-in.`
            : gt`Uses a separate Claude profile and sessions.`
          : gt`Uses the default CLI profile on this environment.`
      }
      control={
        <Switch
          aria-label={title}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      }
    />
  );
}
