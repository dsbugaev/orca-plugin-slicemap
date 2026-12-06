// The loopback receiver for the browser sign-in. It listens on 127.0.0.1 only while a sign-in
// waits, on a fixed port so Slicemap's exact redirect match keeps one client registration;
// when that port is busy it takes a free one (lib/oauth.ts then registers again).
import { createServer, type Server } from "node:http";
import { CALLBACK_PATH, callbackUrl } from "../lib/oauth.ts";

export const PREFERRED_PORT = 47613;
const LIFETIME_MS = 10 * 60_000;
// Orca stops a worker after about five idle minutes; a host call counts as activity.
const KEEP_AWAKE_MS = 60_000;

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  pragma: "no-cache",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Only fixed text from lib/oauth.ts reaches the page; never query parameters or tokens. */
export function callbackPage(ok: boolean, message: string): string {
  const title = ok ? "Connected to Slicemap" : "Sign-in not completed";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Slicemap sign-in</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><main><h1>${title}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

export function callbackReceiver(options: {
  /** `done`: the sign-in attempt is over, so the receiver closes even when it failed. */
  onCallback: (query: URLSearchParams) => Promise<{ ok: boolean; message: string; done?: boolean }>;
  preferredPort?: number;
  log?: (line: string) => void;
  /** A cheap host call made every minute while the receiver listens, so Orca does not stop an
   *  idle worker, and the receiver with it, while the person signs in with the panel closed. */
  keepAwake?: () => Promise<unknown>;
  keepAwakeMs?: number;
}) {
  let server: Server | null = null;
  let port = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let awake: ReturnType<typeof setInterval> | null = null;

  function listen(target: number): Promise<Server> {
    return new Promise((resolve, reject) => {
      const s = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
          res.writeHead(404, HEADERS);
          res.end(callbackPage(false, "Not found."));
          return;
        }
        void options.onCallback(url.searchParams).then(
          (result) => {
            res.writeHead(result.ok ? 200 : 400, HEADERS);
            res.end(callbackPage(result.ok, result.message));
            options.log?.(`sign-in callback: ${result.ok ? "connected" : "not completed"}`);
            if (result.ok) stop("signed in");
            else if (result.done) stop("sign-in finished");
          },
          () => {
            options.log?.("sign-in callback: failed");
            res.writeHead(500, HEADERS);
            res.end(callbackPage(false, "Sign-in could not be completed. Return to Orca and connect again."));
          },
        );
      });
      s.once("error", reject);
      s.listen(target, "127.0.0.1", () => {
        s.off("error", reject);
        resolve(s);
      });
    });
  }

  async function start(): Promise<number> {
    if (!server) {
      const preferred = options.preferredPort ?? PREFERRED_PORT;
      try {
        server = await listen(preferred);
        port = preferred;
      } catch (cause) {
        options.log?.(`callback port ${preferred} unavailable (${(cause as NodeJS.ErrnoException).code ?? "error"}); using a free port`);
        server = await listen(0);
        port = (server.address() as { port: number }).port;
      }
      options.log?.(`sign-in receiver listening on 127.0.0.1:${port}`);
    }
    if (timer) clearTimeout(timer);
    // Lives as long as a sign-in attempt in lib/oauth.ts (10 minutes), whatever the panel asks.
    timer = setTimeout(() => stop("expired"), LIFETIME_MS);
    timer.unref?.();
    if (options.keepAwake && !awake) {
      const keepAwake = options.keepAwake;
      awake = setInterval(() => void keepAwake().catch(() => undefined), options.keepAwakeMs ?? KEEP_AWAKE_MS);
      awake.unref?.();
    }
    return port;
  }

  function stop(reason: string) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (awake) clearInterval(awake);
    awake = null;
    const closing = server;
    server = null;
    port = 0;
    if (closing) {
      options.log?.(`sign-in receiver stopped: ${reason}`);
      closing.closeAllConnections?.();
      closing.close();
    }
  }

  return {
    start,
    stop,
    listening: () => server !== null,
    port: () => port,
    redirectUri(): string {
      if (!server) throw new Error("The sign-in receiver is not running.");
      return callbackUrl(port);
    },
  };
}
