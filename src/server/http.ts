import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { extname } from "node:path";

import { Effect, Schema, Cause, Exit, Fiber } from "effect";

import { Conflict } from "../domain/changes.ts";
import { Start, RunRef } from "../domain/contract.ts";
import { routeBlock } from "../domain/routes.ts";
import { readImage } from "./image.ts";
import type { pairing } from "./pair.ts";
import { createRuns } from "./runs.ts";
import {
  InvalidStoredWorkspace,
  InvalidTree,
  type workspace,
} from "./workspace.ts";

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
  "font-src 'self' data:",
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
class BodyTooLarge extends Error {}
async function body(req: IncomingMessage, max: number) {
  let text = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    text += chunk;
    if (text.length > max) throw new BodyTooLarge();
  }
  return text;
}
class MissingAsset extends Error {}
async function file(res: ServerResponse, name: string) {
  const content = await readFile(
    new URL("../../dist/" + name, import.meta.url)
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new MissingAsset();
    throw error;
  });
  if (/^assets\/[\w.-]+-[\w-]{8}\.(js|css|woff2)$/.test(name))
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("Content-Type", types[extname(name)]);
  res.end(content);
}
type Options = {
  project: string;
  origin: string;
  store?: ReturnType<typeof workspace>;
  runs?: ReturnType<typeof createRuns>;
  pairCode?: () => { url: string; code: string } | undefined;
  auth?: ReturnType<typeof pairing>;
};
export function http({
  project,
  origin,
  store,
  auth,
  pairCode,
  runs = createRuns(project),
}: Options) {
  const host = new URL(origin).host;
  return createServer((req, res) => {
    void handle(req, res);
  });
  async function handle(req: IncomingMessage, res: ServerResponse) {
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
      const url = URL.parse(req.url || "/", origin);
      if (!url || url.origin !== origin || req.url?.startsWith("//"))
        return json({ error: "Invalid request target" }, 400);
      const route = url.pathname;
      if (req.method === "GET" && publicFiles.includes(route))
        return await file(res, route.slice(1));
      if (req.method === "POST" && req.headers.origin !== origin)
        return json({ error: "Invalid origin" }, 403);
      const documentRoute = route === "/" || !!routeBlock(route);
      if (auth) {
        // A navigation from the public launcher omits Strict cookies. Commit a
        // document here first so the next navigation starts on the private host.
        if (route === "/open" && req.method === "GET")
          return await file(res, "open.html");
        if ((route === "/pair" || documentRoute) && req.method === "POST") {
          // routeBlock admits only percent-encoded paths, safe inside an attribute.
          const back = documentRoute ? route : "/";
          const cookie = auth.accept(
            new URLSearchParams(await body(req, 512)).get("code")?.trim() || ""
          );
          if (!cookie) {
            res.writeHead(403, { "Content-Type": "text/html" });
            res.end(`Code invalid or expired. <a href="${back}">Try again</a>`);
            return;
          }
          res.writeHead(303, { "Set-Cookie": cookie, Location: back });
          res.end();
          return;
        }
        if (!auth.paired(req.headers.cookie)) {
          if (req.method === "GET" && documentRoute)
            return await file(res, "pair.html");
          return json({ error: "Pair this device first" }, 401);
        }
      }
      // The document is useful only as a frame. Keep scripting permissions here
      // separate from the main app. Never grant the preview a same-origin identity.
      if (req.method === "GET" && route === "/visual.html") {
        res.setHeader(
          "Content-Security-Policy",
          "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
        );
        res.setHeader(
          "Permissions-Policy",
          "camera=(), microphone=(), geolocation=(), payment=(), clipboard-read=(), clipboard-write=()"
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
                onSuccess: ({ body: bytes, type }) => {
                  res.setHeader("Content-Type", type);
                  res.end(bytes);
                },
              }
            )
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
        if (documentRoute) return await file(res, "index.html");
        if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(route))
          return await file(res, route.slice(1));
        return json({ error: "Missing asset" }, 404);
      }
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json"
      )
        return json({ error: "Invalid request" }, 403);
      if (!auth && route === "/pair-code") {
        const code = pairCode?.();
        return code
          ? json(code)
          : json(
              {
                error:
                  "Phone access is unavailable. Start with --phone and check Tailscale.",
              },
              503
            );
      }
      if (route === "/changes" && store) {
        const data = JSON.parse(await body(req, 10_000_000));
        const revision = store.apply(data);
        runs.drain(store);
        return json({ revision });
      }
      if (route === "/workspace" && store) {
        if (auth && !store.read().tree)
          return json({ error: "Initialize on desktop first" }, 409);
        const revision = store.save(JSON.parse(await body(req, 10_000_000)));
        if (!revision) return json({ error: "Stale revision" }, 409);
        return json({ revision });
      }
      if (!["/ask", "/result", "/stop"].includes(route))
        return json({ error: "Unknown operation" }, 404);
      const data = JSON.parse(await body(req, 500000));
      const { runId } = Schema.decodeUnknownSync(RunRef)(data);
      let job = runs.get(runId);
      if (route === "/ask") {
        const input = Schema.decodeUnknownSync(Start)(data);
        if (
          !input.prompt.trim() ||
          (input.model && !/^[\w./:-]+$/.test(input.model)) ||
          input.model.startsWith("-") ||
          (input.write && input.provider !== "codex")
        )
          return json({ error: "Check the model, prompt and mode." }, 400);

        job = runs.start(input);
      }
      if (!job)
        return json(
          { error: "Run unavailable. Check any worktree before retrying." },
          404
        );
      if (route === "/stop") await Effect.runPromise(Fiber.interrupt(job));
      if (res.destroyed) return;
      const detach = job.addObserver((exit) => {
        if (res.destroyed) return;
        if (Exit.isSuccess(exit)) return json(exit.value);
        if (Cause.hasInterrupts(exit.cause))
          return json({ error: "Stopped." }, 409);
        const error = Cause.squash(exit.cause);
        json(
          {
            error: (error instanceof Error
              ? error.message
              : String(error)
            ).slice(-1800),
          },
          502
        );
      });
      res.once("close", detach);
    } catch (e) {
      if (res.destroyed || res.headersSent) return;
      if (e instanceof Conflict)
        return json({ error: "Conflicting edits" }, 409);
      if (e instanceof BodyTooLarge)
        return json({ error: "Request too large. Select fewer sources." }, 413);
      if (e instanceof MissingAsset)
        return json({ error: "Missing asset" }, 404);
      if (
        req.method === "POST" &&
        (e instanceof SyntaxError ||
          Schema.isSchemaError(e) ||
          e instanceof InvalidTree)
      )
        return json({ error: "Invalid request body" }, 400);
      // Avoid logging request bodies, pairing codes, URLs or workspace content.
      console.error(
        "Folio request failed",
        req.method,
        e instanceof InvalidStoredWorkspace
          ? e.message
          : e instanceof Error
            ? e.name
            : "Unknown error",
        (e as NodeJS.ErrnoException)?.code,
        e instanceof Error
          ? e.stack?.split("\n").find((line) => line.startsWith("    at "))
          : undefined
      );
      return json({ error: "Server error. Check the Folio log." }, 500);
    }
  }
}
