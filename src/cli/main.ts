import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Console, Effect, Schema } from "effect";
import { CliError, Command, Flag } from "effect/cli";
import { ChildProcess } from "effect/process";

import {
  DEFAULT_LABEL,
  LABEL,
  logPath,
  parseStatus,
  plist,
  plistPath,
} from "./launchd.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const server = resolve(root, "server.ts");

const fail = (userMessage: string, cause?: unknown) =>
  new CliError.UserError({ cause: cause ?? userMessage, userMessage });

const project = Flag.Directory("project", { mustExist: true }).pipe(
  Flag.withDescription("Project the agents work in"),
  Flag.withDefault(".")
);
const port = Flag.Int("port").pipe(
  Flag.withDescription("Loopback port"),
  Flag.withSchema(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))
  ),
  Flag.withDefault(4317)
);
const phone = Flag.Boolean("phone").pipe(
  Flag.withDescription("Share over Tailscale HTTPS for a paired phone"),
  Flag.withDefault(false)
);
const label = Flag.String("label").pipe(
  Flag.withDescription("launchd label, for running more than one service"),
  Flag.withSchema(Schema.String.check(Schema.isPattern(LABEL))),
  Flag.withDefault(DEFAULT_LABEL)
);

/** The real Node binary rather than a version-manager shim, so launchd needs no shell setup. */
const node = Effect.try({
  try: () =>
    execFileSync("node", ["-p", "process.execPath"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim(),
  catch: (cause) =>
    fail("Node.js was not found on PATH. Folio's server runs on Node.", cause),
});
const built = Effect.suspend(() =>
  existsSync(resolve(root, "dist", "index.html"))
    ? Effect.void
    : Effect.fail(
        fail(`The web app is not built. Run pnpm build in ${root} first.`)
      )
);

const launchctl = (...args: string[]) =>
  Effect.try({
    try: () =>
      execFileSync("launchctl", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    catch: (cause) =>
      fail(
        cause instanceof Error &&
          "stderr" in cause &&
          typeof cause.stderr === "string"
          ? cause.stderr.trim() || cause.message
          : String(cause),
        cause
      ),
  });
const macOS = Effect.suspend(() =>
  process.platform === "darwin"
    ? Effect.succeed("gui/" + process.getuid!())
    : Effect.fail(fail("The background service needs macOS launchd."))
);
const print = (target: string) =>
  launchctl("print", target).pipe(
    Effect.map(parseStatus),
    Effect.catch(() => Effect.undefined)
  );
// bootout can return, or fail as already in progress, before launchd has released
// the label. Bootstrapping or reporting success sooner would be wrong.
const released = (
  target: string,
  tries = 100
): Effect.Effect<void, CliError.UserError> =>
  print(target).pipe(
    Effect.flatMap((status) =>
      !status
        ? Effect.void
        : tries > 0
          ? Effect.sleep("100 millis").pipe(
              Effect.andThen(released(target, tries - 1))
            )
          : Effect.fail(fail("launchd did not stop " + target + "."))
    )
  );
const stop = (target: string) =>
  launchctl("bootout", target).pipe(
    Effect.ignore,
    Effect.andThen(released(target))
  );
const describe = (
  serviceLabel: string,
  status: ReturnType<typeof parseStatus>
) =>
  [
    `${serviceLabel}: ${status.state}${status.pid ? ` (pid ${status.pid})` : ""}`,
    `http://127.0.0.1:${status.port}${status.phone ? " with phone access" : ""}`,
    status.project,
    `errors in ${logPath(serviceLabel)}`,
  ].join(" · ");

const serve = Command.make(
  "serve",
  { project, port, phone },
  Effect.fn(function* (flags) {
    yield* built;
    const bin = yield* node;
    const args = [server, ...(flags.phone ? ["--phone"] : [])];
    const env = {
      ...process.env,
      PORT: String(flags.port),
      FOLIO_PROJECT: resolve(flags.project),
    };
    // Replacing this process leaves Node as the only process to signal or supervise.
    // Where execve is missing or refused (Windows, older runtimes), run Node as a child.
    yield* Effect.ignore(
      Effect.try(() => process.execve?.(bin, [bin, ...args], env))
    );
    yield* Effect.gen(function* () {
      // Staying in this process group keeps Ctrl+C and terminal input working.
      // Leaving the scope on SIGINT or SIGTERM stops the server.
      const child = yield* ChildProcess.make(bin, args, {
        env,
        detached: false,
        forceKillAfter: "10 seconds",
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      process.exitCode = yield* child.exitCode;
    }).pipe(
      Effect.scoped,
      Effect.mapError((cause) => fail("Folio's server did not run.", cause))
    );
  })
).pipe(Command.withDescription("Run Folio in the foreground"));

const install = Command.make(
  "install",
  { project, port, phone, label },
  Effect.fn(function* (flags) {
    const domain = yield* macOS;
    yield* built;
    const file = plistPath(flags.label);
    const content = plist({
      label: flags.label,
      node: yield* node,
      server,
      project: resolve(flags.project),
      port: flags.port,
      phone: flags.phone,
      path: process.env.PATH ?? "",
    });
    yield* stop(domain + "/" + flags.label);
    yield* Effect.try({
      try: () => {
        mkdirSync(dirname(file), { recursive: true });
        mkdirSync(dirname(logPath(flags.label)), { recursive: true });
        writeFileSync(file, content, { mode: 0o600 });
      },
      catch: (cause) => fail("Could not write " + file + ".", cause),
    });
    yield* launchctl("bootstrap", domain, file).pipe(
      Effect.mapError((cause) =>
        fail("launchd rejected the service: " + cause.userMessage, cause)
      )
    );
    yield* Console.log(
      `Installed ${flags.label}. Folio starts at login on http://127.0.0.1:${flags.port}.` +
        (flags.phone
          ? ` Run folio pair --port ${flags.port} for a phone code.`
          : "")
    );
  })
).pipe(Command.withDescription("Start Folio at login and keep it running"));

const status = Command.make(
  "status",
  { label },
  Effect.fn(function* (flags) {
    const loaded = yield* print((yield* macOS) + "/" + flags.label);
    yield* Console.log(
      loaded
        ? describe(flags.label, loaded)
        : flags.label +
            (existsSync(plistPath(flags.label))
              ? ": installed but not loaded. Run folio service install again."
              : ": not installed")
    );
  })
).pipe(Command.withDescription("Show whether the service is running"));

const restart = Command.make(
  "restart",
  { label },
  Effect.fn(function* (flags) {
    const target = (yield* macOS) + "/" + flags.label;
    yield* launchctl("kickstart", "-k", target).pipe(
      Effect.mapError((cause) =>
        fail(
          flags.label + " is not loaded. Run folio service install first.",
          cause
        )
      )
    );
    yield* Console.log("Restarted " + flags.label + ".");
  })
).pipe(
  Command.withDescription("Restart the service, interrupting active jobs")
);

const uninstall = Command.make(
  "uninstall",
  { label },
  Effect.fn(function* (flags) {
    yield* stop((yield* macOS) + "/" + flags.label);
    yield* Effect.sync(() => rmSync(plistPath(flags.label), { force: true }));
    yield* Console.log("Uninstalled " + flags.label + ".");
  })
).pipe(Command.withDescription("Stop the service and remove it from login"));

const service = Command.make("service").pipe(
  Command.withDescription("Manage the macOS per-user background service"),
  Command.withSubcommands([install, status, restart, uninstall])
);

const PairCode = Schema.Union([
  Schema.Struct({ url: Schema.String, code: Schema.String }),
  Schema.Struct({ error: Schema.String }),
]);
const pair = Command.make(
  "pair",
  { port },
  Effect.fn(function* (flags) {
    const origin = "http://127.0.0.1:" + flags.port;
    const response = yield* Effect.tryPromise({
      try: async (signal) => {
        const result = await fetch(origin + "/pair-code", {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        return { status: result.status, body: await result.text() };
      },
      catch: (cause) =>
        fail(
          `No Folio answered on ${origin}. Start it with folio serve --phone.`,
          cause
        ),
    });
    const unexpected = (cause?: unknown) =>
      fail(
        `${origin} did not return a pairing code (HTTP ${response.status}). Check that --port points at Folio.`,
        cause
      );
    // Folio answers 200 with a code, or 503 while phone access is unavailable.
    if (response.status !== 200 && response.status !== 503)
      return yield* unexpected();
    const reply = yield* Schema.decodeEffect(Schema.fromJsonString(PairCode))(
      response.body
    ).pipe(Effect.mapError(unexpected));
    if ("error" in reply) return yield* fail(reply.error);
    yield* Console.log(
      `Open ${reply.url} on your phone.\nSingle-use code (10 minutes): ${reply.code}`
    );
  })
).pipe(Command.withDescription("Print a single-use code for pairing a phone"));

export const folio = Command.make("folio").pipe(
  Command.withDescription("Local outliner for coding agents"),
  Command.withSubcommands([serve, service, pair])
);
