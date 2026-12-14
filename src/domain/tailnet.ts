// Accept only the MagicDNS name or HTTPS origin printed by Folio.
// No credentials, paths, query strings, arbitrary ports or redirect parameters.
export function tailnetHost(input: string) {
  const match =
    /^(?:https:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net)(?::(8443|10000))?\/?$/i.exec(
      input.trim()
    );
  if (!match) return;
  return match[1].toLowerCase() + (match[2] === "10000" ? ":10000" : "");
}
