import { isIP } from "node:net";
import { Type } from "typebox";
import type { ReadonlyAgentTool } from "../../core/tool";
import { limitText, textResult } from "../../core/tool";

const FETCH_TIMEOUT_MS = 8000;
const FETCH_TEXT_LIMIT = 12_000;
const FETCH_READ_LIMIT = 128_000;
const FETCH_MAX_REDIRECTS = 5;

function isTextLike(contentType: string) {
  return /^(text\/|application\/(json|xml|xhtml\+xml|rss\+xml)|image\/svg\+xml)/i.test(contentType);
}

function stripHtml(input: string) {
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(raw: string): boolean {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(ip)) return true;
  const mappedV4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedV4) return isPrivateIpv4(mappedV4[1]!);
  return false;
}

function assertSafeFetchUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP(S) URLs are supported");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new Error(`Blocked local or private host: ${url.hostname}`);
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4 && isPrivateIpv4(host)) {
    throw new Error(`Blocked local or private host: ${url.hostname}`);
  }
  if (ipVersion === 6 && isPrivateIpv6(host)) {
    throw new Error(`Blocked local or private host: ${url.hostname}`);
  }
  return url;
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  if (!response.body || typeof response.body.getReader !== "function") {
    const raw = await response.text();
    if (raw.length > limit) throw new Error(`Response too large: ${raw.length} characters`);
    return raw;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        raw += decoder.decode(value, { stream: true });
        if (raw.length > limit) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`Response too large: exceeds ${limit} characters`);
        }
      }
    }
    raw += decoder.decode();
    if (raw.length > limit) {
      throw new Error(`Response too large: ${raw.length} characters`);
    }
    return raw;
  } finally {
    reader.releaseLock();
  }
}

export function createWebFetchTool(fetchImpl: typeof fetch = fetch): ReadonlyAgentTool<{ url: string }, unknown> {
  return {
    name: "web_fetch",
    label: "Fetch Web",
    description: "Fetch bounded readable text from a public HTTP(S) URL.",
    parameters: Type.Object({
      url: Type.String({ description: "Public HTTP or HTTPS URL to fetch" }),
    }),
    readOnly: true,
    permission: {
      request: (args) => {
        const url = assertSafeFetchUrl(String(args.url ?? ""));
        return {
          capability: "network",
          risk: "elevated",
          target: String(url),
          normalizedTarget: `network:${url.origin}`,
          targetInWorkspace: false,
        };
      },
      preview: (args) => ({
        title: `Fetch ${String(args.url ?? "")}`,
        description: "Fetch readable text over HTTP(S).",
        args: { url: String(args.url ?? "") },
      }),
    },
    execute: async ({ args, signal }) => {
      let currentUrl = assertSafeFetchUrl(String(args.url ?? ""));

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      try {
        let response: Response | undefined;
        for (let hop = 0; hop <= FETCH_MAX_REDIRECTS; hop += 1) {
          response = await fetchImpl(currentUrl, { signal: controller.signal, redirect: "manual" });
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            if (!location) break;
            if (hop === FETCH_MAX_REDIRECTS) throw new Error(`Too many redirects (max ${FETCH_MAX_REDIRECTS})`);
            currentUrl = assertSafeFetchUrl(new URL(location, currentUrl).toString());
            continue;
          }
          break;
        }
        if (!response) throw new Error("No response received");

        const contentType = response.headers.get("content-type") ?? "";
        if (!isTextLike(contentType)) throw new Error(`Unsupported content type: ${contentType || "unknown"}`);

        const raw = await readBoundedText(response, FETCH_READ_LIMIT);
        const readable = contentType.includes("html") ? stripHtml(raw) : raw;
        const limited = limitText(readable, FETCH_TEXT_LIMIT);
        const body = response.ok ? limited.text : `HTTP ${response.status} ${response.statusText || "Error"}\n${limited.text}`.trim();
        return textResult(body, {
          url: String(args.url ?? ""),
          finalUrl: response.url || String(currentUrl),
          status: response.status,
          ok: response.ok,
          contentType,
          truncation: limited.truncation,
        }, !response.ok);
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
