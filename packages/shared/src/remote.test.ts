import { describe, expect, it } from "vite-plus/test";

import {
  getPairingTokenFromUrl,
  setPairingTokenOnUrl,
  stripPairingTokenFromUrl,
} from "./remote.ts";

describe("remote", () => {
  it("reads the pairing token from the fragment, or from a query that still carries it", () => {
    expect(getPairingTokenFromUrl(new URL("http://localhost:3773/pair#token=abc"))).toBe("abc");
    expect(getPairingTokenFromUrl(new URL("http://localhost:3773/pair?token=abc"))).toBe("abc");
    expect(getPairingTokenFromUrl(new URL("http://localhost:3773/pair"))).toBeNull();
  });

  it("moves the token to the fragment and strips it from both places", () => {
    const url = setPairingTokenOnUrl(new URL("http://localhost:3773/pair?token=old"), "new");
    expect(url.toString()).toBe("http://localhost:3773/pair#token=new");
    expect(stripPairingTokenFromUrl(url).toString()).toBe("http://localhost:3773/pair");
  });
});
