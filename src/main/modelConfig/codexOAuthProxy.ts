const CODEX_AUTH_ENDPOINTS = new Set([
  "https://auth.openai.com/oauth/token",
  "https://auth.openai.com/api/accounts/deviceauth/usercode",
  "https://auth.openai.com/api/accounts/deviceauth/token",
]);

type SessionFetch = (input: string | Request, init?: RequestInit) => Promise<Response>;

// pi-ai uses global fetch for Codex OAuth and does not expose a transport hook.
// Use Chromium's proxy resolution only for the SDK's outbound OAuth POSTs.
export function withCodexOAuthProxy(nodeFetch: typeof fetch, sessionFetch: SessionFetch): typeof fetch {
  return (input, init) => {
    const isRequest = input instanceof Request;
    const url = isRequest ? input.url : String(input);
    const method = init?.method ?? (isRequest ? input.method : "GET");
    if (method.toUpperCase() !== "POST" || !CODEX_AUTH_ENDPOINTS.has(url)) {
      return nodeFetch(input, init);
    }
    return sessionFetch(isRequest ? input : url, { ...init, credentials: "omit" });
  };
}
