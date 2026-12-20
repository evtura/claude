import { readFileSync } from "node:fs";
import { Agent, fetch as undiciFetch } from "undici";
import type { ProfileConfig } from "./config.js";

export function buildFetch(cfg: Pick<ProfileConfig, "insecureSkipVerify" | "caCertPath" | "timeoutMs">): typeof globalThis.fetch {
  let dispatcher: Agent | undefined;
  if (cfg.insecureSkipVerify || cfg.caCertPath) {
    dispatcher = new Agent({
      connect: {
        rejectUnauthorized: !cfg.insecureSkipVerify,
        ca: cfg.caCertPath ? readFileSync(cfg.caCertPath) : undefined,
      },
    });
  }

  return ((input: RequestInfo | URL, init?: RequestInit) => {
    return undiciFetch(input as any, {
      ...(init as any),
      dispatcher,
      signal: init?.signal ?? AbortSignal.timeout(cfg.timeoutMs),
    }) as unknown as Promise<Response>;
  }) as typeof globalThis.fetch;
}
