import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_LABEL = "dev.folio.server";
export const LABEL = /^dev\.folio\.[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface Service {
  label: string;
  executable: string;
  cli?: string | undefined;
  project: string;
  port: number;
  phone: boolean;
  /** The installing shell's PATH, so the agent CLIs, mise shims and tailscale resolve under launchd. */
  path: string;
}

export const plistPath = (label: string) =>
  join(homedir(), "Library", "LaunchAgents", label + ".plist");
export const logPath = (label: string) =>
  join(homedir(), "Library", "Logs", "Folio", label + ".log");

const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const strings = (values: string[]) =>
  values.map((value) => `<string>${xml(value)}</string>`).join("");

// Only PATH, PORT and FOLIO_PROJECT reach the service: the rest of the installing
// environment may hold tokens. Stdout is dropped because phone mode prints pairing
// codes there; `folio pair` fetches a code on demand.
export function plist(service: Service) {
  const args = [service.executable];
  if (service.cli) args.push(service.cli);
  args.push(
    "serve",
    "--project",
    service.project,
    "--port",
    String(service.port)
  );
  if (service.phone) args.push("--phone");
  const env = {
    PATH: service.path,
    PORT: String(service.port),
    FOLIO_PROJECT: service.project,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${strings([service.label])}
  <key>ProgramArguments</key><array>${strings(args)}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([key, value]) => `<key>${key}</key>${strings([value])}`)
    .join("")}</dict>
  <key>WorkingDirectory</key>${strings([service.project])}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key>${strings([logPath(service.label)])}
</dict>
</plist>
`;
}

/** Reads the fields Folio reports from `launchctl print gui/<uid>/<label>`. */
export function parseStatus(print: string) {
  const field = (pattern: RegExp) => print.match(pattern)?.[1];
  const pid = field(/^\tpid = (\d+)$/m);
  const port = field(/^\t\tPORT => (\d+)$/m);
  return {
    state: field(/^\tstate = (.+)$/m) ?? "unknown",
    pid: pid ? Number(pid) : undefined,
    port: port ? Number(port) : undefined,
    project: field(/^\t\tFOLIO_PROJECT => (.+)$/m),
    phone: /^\t\t--phone$/m.test(print),
  };
}
