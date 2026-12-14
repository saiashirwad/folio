import { readImage } from "./image.ts";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { Effect, Schema } from "effect";
import { Ask } from "../domain/contract.ts";
import { run } from "./runner.ts";
import type { workspace } from "./workspace.ts";
import type { pairing } from "./pair.ts";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
};
const appPolicy = [
  "default-src 'self'",
  "img-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");
const publicFiles = [
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/sw.js",
];
async function body(req: IncomingMessage, max: number) {
  let text = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    text += chunk;
    if (text.length > max) throw RangeError();
  }
  return text;
}
async function file(res: ServerResponse, name: string) {
  const content = await readFile("dist/" + name);
  res.setHeader("Content-Type", types[extname(name)]);
  res.end(content);
}
type Options = {
  project: string;
  origin: string;
  store?: ReturnType<typeof workspace>;
  auth?: ReturnType<typeof pairing>;
};
export function http({ project, origin, store, auth }: Options) {
  const host = new URL(origin).host;
  return createServer(async (req, res) => {
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    res.setHeader("Content-Security-Policy", appPolicy);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      if (req.headers.host !== host)
        return json({ error: "Invalid host" }, 403);
      const url = new URL(req.url || "/", origin);
      const route = url.pathname;
      if (req.method === "GET" && publicFiles.includes(route))
        return await file(res, route.slice(1));
      if (req.method === "POST" && req.headers.origin !== origin)
        return json({ error: "Invalid origin" }, 403);
      if (auth) {
        if (route === "/pair" && req.method === "POST") {
          const cookie = auth.accept(
            new URLSearchParams(await body(req, 512)).get("code")?.trim() || "",
          );
          if (!cookie) {
            res.writeHead(403, { "Content-Type": "text/html" });
            res.end('Code invalid or expired. <a href="/">Try again</a>');
            return;
          }
          res.writeHead(303, { "Set-Cookie": cookie, Location: "/" });
          res.end();
          return;
        }
        if (!auth.paired(req.headers.cookie)) {
          if (req.method === "GET" && route === "/")
            return await file(res, "pair.html");
          return json({ error: "Pair this device first" }, 401);
        }
      }
      // The document is useful only as a frame. Keep scripting permissions here
      // separate from the main app. Never grant the preview a same-origin identity.
      if (req.method === "GET" && route === "/visual.html") {
        res.setHeader(
          "Content-Security-Policy",
          "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
        );
        res.setHeader(
          "Permissions-Policy",
          "camera=(), microphone=(), geolocation=(), payment=(), clipboard-read=(), clipboard-write=()",
        );
        res.setHeader("Referrer-Policy", "no-referrer");
        return await file(res, "visual.html");
      }
      if (req.method === "GET") {
        if (route === "/image") {
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          if (req.headers["sec-fetch-site"] === "cross-site")
            return json({ error: "Invalid origin" }, 403);
          return await Effect.runPromise(
            Effect.match(
              readImage(project, url.searchParams.get("path") ?? ""),
              {
                onFailure: () => json({ error: "Image unavailable" }, 404),
                onSuccess: ({ body, type }) => {
                  res.setHeader("Content-Type", type);
                  res.end(body);
                },
              },
            ),
          );
        }
        if (route === "/project") return json({ project });
        if (route === "/workspace") {
          const snapshot = store?.read();
          if (
            !snapshot ||
            url.searchParams.get("since") === String(snapshot.revision)
          ) {
            res.writeHead(204);
            res.end();
            return;
          }
          return json(snapshot);
        }
        if (route === "/") return await file(res, "index.html");
        if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(route))
          return await file(res, route.slice(1));
        return json({ error: "Missing asset" }, 404);
      }
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json"
      )
        return json({ error: "Invalid request" }, 403);
      if (route === "/workspace" && store) {
        if (auth && !store.read().tree)
          return json({ error: "Initialize on desktop first" }, 409);
        const revision = store.save(JSON.parse(await body(req, 10_000_000)));
        if (!revision) return json({ error: "Stale revision" }, 409);
        return json({ revision });
      }
      if (route !== "/ask") return json({ error: "Unknown operation" }, 404);
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const input = Schema.decodeUnknownSync(Ask.input)(
        JSON.parse(await body(req, 500000)),
      );
      if (
        !input.prompt.trim() ||
        (input.model && !/^[\w./:-]+$/.test(input.model)) ||
        input.model.startsWith("-") ||
        (input.write && input.provider !== "codex")
      )
        return json({ error: "Check the model, prompt and mode." }, 400);
      const action = Effect.tryPromise({
        try: () => run(input, abort.signal),
        catch: (e) => (e instanceof Error ? e : Error(String(e))),
      }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Ask.output)));
      await Effect.runPromise(
        Effect.match(action, {
          onSuccess: (out) => json(out),
          onFailure: (e) =>
            json(
              Schema.decodeUnknownSync(Ask.failure)({
                error: e.message.slice(-1800),
              }),
              502,
            ),
        }),
      );
    } catch (e) {
      if (res.destroyed || res.headersSent) return;
      if (e instanceof RangeError)
        return json({ error: "Request too large. Select fewer sources." }, 413);
      if (req.method === "GET") return json({ error: "Missing asset" }, 404);
      return json({ error: "Invalid request body or failed save" }, 400);
    }
  });
}
