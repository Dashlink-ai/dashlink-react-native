import { NativeModules, Platform } from "react-native";

export type PendingDynamicLink = {
  appUrl?: string;
  destinationUrl?: string;
  fallbackUrl?: string;
  clickId?: string;
  isDeferred?: boolean;
  matchType?: string;
  outcome?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  shortUrl?: string;
};

type NativeSdk = {
  getDynamicLink(): Promise<PendingDynamicLink | null>;
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null>;
};

const Native: NativeSdk | undefined = NativeModules.Dashlink;

function requireNative(): NativeSdk {
  if (!Native) {
    throw new Error(
      `Dashlink native module is not linked (${Platform.OS}). Rebuild the app after adding @dashlink/react-native.`
    );
  }
  return Native;
}

export const Dashlink = {
  sdkVersion: "1.0.0" as const,
  getDynamicLink(): Promise<PendingDynamicLink | null> {
    return requireNative().getDynamicLink();
  },
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null> {
    return requireNative().handleUniversalLink(url);
  },
};

export default Dashlink;
