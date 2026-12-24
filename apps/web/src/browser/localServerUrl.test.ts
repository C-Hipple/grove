import { describe, expect, it } from "vite-plus/test";

import { resolveLocalServerUrl } from "./localServerUrl";

describe("resolveLocalServerUrl", () => {
  it("keeps the loopback host a server names and gives a wildcard bind address one", () => {
    expect(resolveLocalServerUrl("http://127.0.0.1:8081/config?q=1#top")).toBe(
      "http://127.0.0.1:8081/config?q=1#top",
    );
    expect(resolveLocalServerUrl("http://[::1]:8081/config")).toBe("http://[::1]:8081/config");
    expect(resolveLocalServerUrl("localhost:3000/app")).toBe("http://localhost:3000/app");
    expect(resolveLocalServerUrl("http://0.0.0.0:8081/config")).toBe(
      "http://localhost:8081/config",
    );
    expect(resolveLocalServerUrl("http://[::]:8000/")).toBe("http://localhost:8000/");
  });
});
