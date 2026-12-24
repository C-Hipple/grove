import type { ScheduledTaskWebhookEndpoint } from "@t3tools/contracts";

/** The address other programs on this computer post to. */
export function webhookAddress(
  endpoint: ScheduledTaskWebhookEndpoint,
  httpBaseUrl: string | null,
): string {
  return httpBaseUrl === null
    ? (endpoint.url ?? endpoint.path)
    : new URL(endpoint.path, httpBaseUrl).href;
}
