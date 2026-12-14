// Accept only the MagicDNS name or HTTPS origin printed by Folio, or its /open page.
// No credentials, other paths, query strings, arbitrary ports or redirect parameters.
export function tailnetHost(input: string) {
  const match =
    /^(?:https:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net)(?::(8443|10000))?(\/[a-z]*)?$/i.exec(
      input.trim()
    );
  // The i flag covers the scheme and name. The path is compared case-sensitively.
  if (!match || ![undefined, "/", "/open"].includes(match[3])) return;
  return match[1].toLowerCase() + (match[2] ? ":" + match[2] : "");
}
