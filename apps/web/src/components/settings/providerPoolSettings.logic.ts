import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderPoolConfig,
  ProviderPoolId,
  type ProviderPoolStrategy,
} from "@t3tools/contracts";
import { msg } from "gt-react";

export const POOL_STRATEGIES: ReadonlyArray<{
  readonly value: ProviderPoolStrategy;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "least_used",
    label: msg("Least used"),
    description: msg("Picks the account with the most remaining quota."),
  },
  {
    value: "earliest_reset",
    label: msg("Soonest reset"),
    description: msg("Uses the account whose quota window resets soonest."),
  },
  {
    value: "round_robin",
    label: msg("Round robin"),
    description: msg("Rotates through selected accounts in the order below."),
  },
  {
    value: "priority",
    label: msg("Priority"),
    description: msg("Uses accounts in the order below (#1 first) until one hits a limit."),
  },
];

export function makePoolId(
  displayName: string,
  driver: ProviderDriverKind,
  existing: Readonly<Record<string, ProviderPoolConfig>>,
): ProviderPoolId {
  const raw = displayName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, 48);
  const base = raw || `${driver.slice(0, 48)}-pool`;
  if (!Object.hasOwn(existing, base)) {
    return ProviderPoolId.make(base);
  }
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base.slice(0, 56)}-${i}`;
    if (!Object.hasOwn(existing, candidate)) {
      return ProviderPoolId.make(candidate);
    }
  }
  return ProviderPoolId.make(`pool-${Date.now()}`);
}

export function driverLabel(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver as keyof typeof PROVIDER_DISPLAY_NAMES] ?? String(driver);
}
