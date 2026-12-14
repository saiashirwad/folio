import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect, Schema } from "effect";
import { Ask } from "./contract.ts";
import { run } from "./runner.ts";

const port = Number(process.env.PORT || 4317);
const address = "127.0.0.1:" + port;
const project = resolve(process.env.FOLIO_PROJECT || process.cwd());
const types: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
};
createServer(async (req, res) => {
  const url = req.url || "/";
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader("Cache-Control", "no-store");
  const json = (value: unknown, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (req.headers.host !== address) return json({ error: "Invalid host" }, 403);
  if (req.method === "GET") {
    if (url === "/project") return json({ project });
    const file = url === "/" ? "index.html" : url.slice(1);
    if (
      file === "index.html" ||
      /^assets\/[\w.-]+\.(js|css|woff2)$/.test(file)
    ) {
      try {
        const body = await readFile("dist/" + file);
        res.setHeader("Content-Type", types[file.split(".").pop()!]);
        res.end(body);
        return;
      } catch {}
    }
    return json({ error: "Missing asset" }, 404);
  }
  if (
    req.method !== "POST" ||
    url !== "/ask" ||
    req.headers.origin !== "http://" + address ||
    req.headers["content-type"] !== "application/json"
  )
    return json({ error: "Invalid request" }, 403);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    let raw = "";
    req.setEncoding("utf8");
    for await (const part of req) {
      raw += part;
      if (raw.length > 500000)
        return json({ error: "Select fewer sources to fit the context." }, 413);
    }
    const input = Schema.decodeUnknownSync(Ask.input)(JSON.parse(raw));
    if (
      !input.prompt.trim() ||
      (input.model && !/^[\w./:-]+$/.test(input.model)) ||
      input.model.startsWith("-") ||
      (input.write && input.provider !== "codex")
    )
      return json({ error: "Check the model, prompt and mode." }, 400);
    const action = Effect.tryPromise({
      try: () => run(input, abort.signal),
      catch: (e) => (e instanceof Error ? e : new Error(String(e))),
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
  } catch {
    if (!res.destroyed) json({ error: "Invalid request body" }, 400);
  }
}).listen(port, "127.0.0.1", () =>
  console.log("Folio at http://" + address + " · " + project),
);
