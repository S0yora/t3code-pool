import { useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import type { ProviderAccountProfile, ProviderProfileMode } from "./providerAccountProfile";

export function ProviderAccountProfileRow({
  profile,
  mode,
  managed,
  disabled,
  onChange,
}: {
  readonly profile: ProviderAccountProfile;
  readonly mode: ProviderProfileMode;
  readonly managed: boolean;
  readonly disabled: boolean;
  readonly onChange: (mode: ProviderProfileMode) => void;
}) {
  const gt = useGT();
  const title = gt`Account profile`;
  const labels = {
    default: gt`CLI default`,
    shared: gt`Shared sessions`,
    private: gt`Private profile`,
  };
  return (
    <SettingsRow
      title={title}
      description={
        mode === "private"
          ? gt`Separate settings and sessions. You may need to sign in again.`
          : mode === "shared"
            ? gt`Shared settings and sessions, separate sign-ins.`
            : gt`Uses the default CLI profile on this environment.`
      }
      control={
        <Select
          value={mode}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === "private" || next === "shared" || next === "default") onChange(next);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={title}
            className="w-full @min-[32rem]/settings-row:w-56"
          >
            <SelectValue>{labels[mode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {managed ? null : <SelectItem value="default">{labels.default}</SelectItem>}
            {profile.driver === "codex" ? (
              <SelectItem value="shared">{labels.shared}</SelectItem>
            ) : null}
            <SelectItem value="private">{labels.private}</SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}
