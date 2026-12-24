import { describe, expect, it } from "vite-plus/test";

import { isTransportConnectionErrorMessage } from "./transport.ts";

describe("isTransportConnectionErrorMessage", () => {
  it("returns true for React Native disconnected socket errors", () => {
    expect(
      isTransportConnectionErrorMessage(
        "The operation couldn't be completed. Socket is not connected",
      ),
    ).toBe(true);
  });

  it("recognizes connection errors but not a sentence that continues", () => {
    for (const sentence of [
      "Ubuntu disconnected.",
      "Ubuntu stopped responding.",
      "Ubuntu could not establish a WebSocket connection.",
    ]) {
      expect(isTransportConnectionErrorMessage(sentence)).toBe(true);
    }
    expect(
      isTransportConnectionErrorMessage(
        "Your ChatGPT connection expired or was disconnected. Sign in again.",
      ),
    ).toBe(false);
  });
});
