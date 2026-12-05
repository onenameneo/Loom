import { describe, expect, it, vi } from "vitest";
import { withCodexOAuthProxy } from "./codexOAuthProxy";

const tokenUrl = "https://auth.openai.com/oauth/token";

describe("withCodexOAuthProxy", () => {
  it.each([
    tokenUrl,
    "https://auth.openai.com/api/accounts/deviceauth/usercode",
    "https://auth.openai.com/api/accounts/deviceauth/token",
  ])("routes %s through the Electron session", async (url) => {
    const nodeFetch = vi.fn<typeof fetch>();
    const response = new Response("{}", { status: 400 });
    const sessionFetch = vi.fn().mockResolvedValue(response);
    const init = { method: "POST", body: new URLSearchParams(), signal: new AbortController().signal };

    await expect(withCodexOAuthProxy(nodeFetch, sessionFetch)(new URL(url), init)).resolves.toBe(response);
    expect(sessionFetch).toHaveBeenCalledWith(url, { ...init, credentials: "omit" });
    expect(nodeFetch).not.toHaveBeenCalled();
  });

  it("preserves a POST Request and does not retry a proxy failure on the Node transport", async () => {
    const nodeFetch = vi.fn<typeof fetch>();
    const failure = new Error("Proxy unavailable");
    const sessionFetch = vi.fn().mockRejectedValue(failure);
    const request = new Request(tokenUrl, { method: "POST", body: "grant_type=refresh_token" });

    await expect(withCodexOAuthProxy(nodeFetch, sessionFetch)(request)).rejects.toBe(failure);
    expect(sessionFetch).toHaveBeenCalledWith(request, { credentials: "omit" });
    expect(nodeFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["http://localhost:1455/auth/callback", "POST"],
    ["https://auth.openai.com/oauth/token.example", "POST"],
    ["https://auth.openai.com.example/oauth/token", "POST"],
    ["https://api.openai.com/v1/responses", "POST"],
    [tokenUrl, "GET"],
  ])("leaves %s (%s) on the original fetch", async (url, method) => {
    const response = new Response("{}");
    const nodeFetch = vi.fn<typeof fetch>().mockResolvedValue(response);
    const sessionFetch = vi.fn();
    const init = { method };

    await expect(withCodexOAuthProxy(nodeFetch, sessionFetch)(url, init)).resolves.toBe(response);
    expect(nodeFetch).toHaveBeenCalledWith(url, init);
    expect(sessionFetch).not.toHaveBeenCalled();
  });
});
