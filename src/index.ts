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
  configure(apiKey: string): Promise<void>;
  setDynamicLinkHosts(hosts: string[]): Promise<void>;
  getDynamicLink(): Promise<PendingDynamicLink | null>;
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null>;
};

const Native: NativeSdk | undefined = NativeModules.Dashlink;

function requireNative(): NativeSdk {
  if (!Native) {
    throw new Error(
      `Dashlink native module is not linked (${Platform.OS}). Rebuild the app after adding @dashlink-ai/react-native.`
    );
  }
  return Native;
}

export const Dashlink = {
  sdkVersion: "1.0.2" as const,
  configure(apiKey: string): Promise<void> {
    return requireNative().configure(apiKey);
  },
  /**
   * Hosts the SDK may treat as Dynamic Link domains. Required. An empty list
   * lets any https URL with a back-half through.
   */
  setDynamicLinkHosts(hosts: string[]): Promise<void> {
    return requireNative().setDynamicLinkHosts(hosts);
  },
  getDynamicLink(): Promise<PendingDynamicLink | null> {
    return requireNative().getDynamicLink();
  },
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null> {
    return requireNative().handleUniversalLink(url);
  },
};

export default Dashlink;
