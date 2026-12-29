import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";

import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Cause, Data, Effect, Exit, Schema, Scope, Stream } from "effect";
import {
  HttpMiddleware,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";

import { Conflict } from "../domain/changes.ts";
import { RunRef } from "../domain/contract.ts";
import { routeBlock } from "../domain/routes.ts";
import { protocol } from "../domain/workspace.ts";
import { assets } from "./assets.ts";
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
const body = (req: HttpServerRequest.HttpServerRequest, max: number) =>
  req.stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => {
        if (text.length + chunk.length > max) throw new BodyTooLarge();
        return text + chunk;
      }
    )
  );
class MissingAsset extends Data.TaggedError("MissingAsset") {}
class AssetError extends Data.TaggedError("AssetError")<{ cause: unknown }> {}
const file = (name: string, coding?: "br" | "gzip") =>
  Effect.gen(function* () {
    const stored = name + (coding ? packed[coding] : "");
    const path = assets?.get(stored);
    if (assets && !path) return yield* new MissingAsset();
    const content = yield* Effect.tryPromise({
      try: () =>
        readFile(path ?? new URL("../../dist/" + stored, import.meta.url)),
      catch: (error) =>
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new MissingAsset()
          : new AssetError({ cause: error }),
    });
    return Response.uint8Array(content, {
      contentType: types[extname(name)],
      headers: {
        ...(/^assets\/[\w.-]+-[\w-]{8}\.(js|css|woff2)$/.test(name) && {
          "Cache-Control": "private, max-age=31536000, immutable",
        }),
        ...(coding && { "Content-Encoding": coding, Vary: "Accept-Encoding" }),
      },
    });
  });
// The build stores large scripts and stylesheets compressed beside the original.
const packed = { br: ".br", gzip: ".gz" };
const asset = (name: string, accept = "") => {
  const weights = new Map(
    accept
      .toLowerCase()
      .split(",")
      .map((part) => {
        const [coding, ...params] = part.split(";").map((item) => item.trim());
        const q = params.find((item) => item.startsWith("q="));
        return [coding, q ? Number(q.slice(2)) : 1];
      })
  );
  const coding = (["br", "gzip"] as const).find(
    (item) => (weights.get(item) ?? weights.get("*") ?? 0) > 0
  );
  return coding && /\.(js|css)$/.test(name)
    ? file(name, coding).pipe(Effect.catchTag("MissingAsset", () => file(name)))
    : file(name);
};
const json = (value: unknown, status = 200) =>
  Response.jsonUnsafe(value, { status });
const headers = {
  "content-security-policy": appPolicy,
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
type Options = {
  project: string;
  origin: string;
  store: ReturnType<typeof workspace>;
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
  const handle = Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    return yield* routeRequest(req).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failure(req.method, Cause.squash(cause)))
      ),
      Effect.map((response) =>
        Response.setHeaders(response, { ...headers, ...response.headers })
      )
    );
  });
  const scope = Scope.makeUnsafe();
  // Only the paired listener crosses a slow link. On loopback, compressing a
  // large workspace takes longer than sending it. Nothing here returns a secret:
  // the pairing cookie is sent with an empty body, which is never compressed.
  const app = auth
    ? HttpMiddleware.compression({ algorithms: ["br", "gzip"] })(handle)
    : handle;
  const server = createServer(
    Effect.runSync(
      NodeHttpServer.makeHandler(app, { scope }).pipe(
        Effect.provide(NodeHttpPlatform.layer)
      )
    )
  );
  server.once("close", () => Effect.runFork(Scope.close(scope, Exit.void)));
  return server;

  function routeRequest(req: HttpServerRequest.HttpServerRequest) {
    return Effect.gen(function* () {
      if (req.headers.host !== host)
        return json({ error: "Invalid host" }, 403);
      const url = URL.parse(req.url || "/", origin);
      if (!url || url.origin !== origin || req.url?.startsWith("//"))
        return json({ error: "Invalid request target" }, 400);
      const route = url.pathname;
      if (req.method === "GET" && publicFiles.includes(route))
        return yield* file(route.slice(1));
      if (req.method === "POST" && req.headers.origin !== origin)
        return json({ error: "Invalid origin" }, 403);
      const documentRoute = route === "/" || !!routeBlock(route);
      if (auth) {
        // A navigation from the public launcher omits Strict cookies. Commit a
        // document here first so the next navigation starts on the private host.
        if (route === "/open" && req.method === "GET")
          return yield* file("open.html");
        if ((route === "/pair" || documentRoute) && req.method === "POST") {
          // routeBlock admits only percent-encoded paths, safe inside an attribute.
          const back = documentRoute ? route : "/";
          const cookie = auth.accept(
            new URLSearchParams(yield* body(req, 512)).get("code")?.trim() || ""
          );
          if (!cookie) {
            return Response.text(
              `Code invalid or expired. <a href="${back}">Try again</a>`,
              { status: 403, contentType: "text/html" }
            );
          }
          return Response.empty({
            status: 303,
            headers: { "set-cookie": cookie, location: back },
          });
        }
        if (!auth.paired(req.headers.cookie)) {
          if (req.method === "GET" && documentRoute)
            return yield* file("pair.html");
          return json({ error: "Pair this device first" }, 401);
        }
      }
      // The document is useful only as a frame. Keep scripting permissions here
      // separate from the main app. Never grant the preview a same-origin identity.
      if (req.method === "GET" && route === "/visual.html") {
        return Response.setHeaders(yield* file("visual.html"), {
          "content-security-policy":
            "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
          "permissions-policy":
            "camera=(), microphone=(), geolocation=(), payment=(), clipboard-read=(), clipboard-write=()",
          "referrer-policy": "no-referrer",
        });
      }
      if (req.method === "GET") {
        if (route === "/image") {
          const image =
            req.headers["sec-fetch-site"] === "cross-site"
              ? json({ error: "Invalid origin" }, 403)
              : yield* Effect.match(
                  readImage(project, url.searchParams.get("path") ?? ""),
                  {
                    onFailure: () => json({ error: "Image unavailable" }, 404),
                    onSuccess: ({ body: bytes, type }) =>
                      Response.uint8Array(bytes, { contentType: type }),
                  }
                );
          return Response.setHeader(
            image,
            "cross-origin-resource-policy",
            "same-origin"
          );
        }
        if (route === "/project") return json({ project });
        if (route === "/workspace") {
          const since = url.searchParams.get("since");
          const epoch = url.searchParams.get("epoch");
          if (since && epoch) {
            const head = store.head();
            if (since === String(head.revision) && epoch === head.epoch) {
              return Response.empty({ status: 204 });
            }
          }
          return json(store.read());
        }
        if (route === "/changes") {
          const since = url.searchParams.get("since") ?? "";
          if (!/^\d{1,15}$/.test(since))
            return json({ error: "Invalid request" }, 400);
          const page = store.changes(
            Number(since),
            url.searchParams.get("epoch") ?? ""
          );
          if (page === "current") {
            return Response.empty({ status: 204 });
          }
          // The reader's history is not this one, or its start has been pruned.
          if (page === "gone")
            return json(
              { error: "History unavailable. Read the workspace again." },
              410
            );
          return json(page);
        }
        if (documentRoute) return yield* file("index.html");
        if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(route))
          return yield* asset(
            route.slice(1),
            auth && req.headers["accept-encoding"]
          );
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
      // Older tabs lack the protocol header. Reject writes before opening a transaction.
      const sent = req.headers["x-folio-protocol"];
      if (
        sent !== protocol &&
        ["/changes", "/workspace", "/stop"].includes(route)
      )
        return json({ error: "Reload to update Folio." }, 426);
      if (route === "/changes") {
        const data = JSON.parse(yield* body(req, 10_000_000));
        const revision = store.apply(data);
        runs.drain(store);
        return json({ epoch: store.head().epoch, revision });
      }
      if (route === "/workspace") {
        if (auth && !store.head().revision)
          return json({ error: "Initialize on desktop first" }, 409);
        const revision = store.save(JSON.parse(yield* body(req, 10_000_000)));
        if (!revision) return json({ error: "Stale revision" }, 409);
        return json({ epoch: store.head().epoch, revision });
      }
      if (route !== "/stop") return json({ error: "Unknown operation" }, 404);
      const { runId } = yield* Schema.decodeUnknownEffect(RunRef)(
        JSON.parse(yield* body(req, 500000))
      );
      const stopped = yield* runs.stop(runId, store);
      if (stopped === "unknown")
        return json(
          { error: "Run unavailable. Check any worktree before retrying." },
          404
        );
      if (stopped === "unsaved")
        return json(
          { error: "Run stopped but not saved yet. Check the Folio log." },
          503
        );
      return json({});
    });
  }
}
function failure(method: string, e: unknown) {
  if (e instanceof Conflict) return json({ error: "Conflicting edits" }, 409);
  if (e instanceof BodyTooLarge)
    return json({ error: "Request too large. Select fewer sources." }, 413);
  if (e instanceof MissingAsset) return json({ error: "Missing asset" }, 404);
  if (
    method === "POST" &&
    (e instanceof SyntaxError ||
      Schema.isSchemaError(e) ||
      e instanceof InvalidTree)
  )
    return json({ error: "Invalid request body" }, 400);
  // Avoid logging request bodies, pairing codes, URLs or workspace content.
  console.error(
    "Folio request failed",
    method,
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
