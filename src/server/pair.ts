import { randomBytes, timingSafeEqual } from "node:crypto";
export function pairing() {
  const session = randomBytes(32).toString("hex");
  let code = "";
  let expires = 0;
  function rotate() {
    code = randomBytes(8).toString("hex");
    expires = Date.now() + 10 * 60_000;
    return code;
  }
  return {
    rotate,
    revokeCode() {
      code = "";
    },
    accept(value: string) {
      if (
        !code ||
        Date.now() > expires ||
        !/^[a-f0-9]{16}$/i.test(value) ||
        !timingSafeEqual(Buffer.from(code), Buffer.from(value.toLowerCase()))
      )
        return;
      code = "";
      return (
        "__Host-folio=" +
        session +
        "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000"
      );
    },
    paired(cookie = "") {
      return cookie.split(/;\s*/).includes("__Host-folio=" + session);
    },
  };
}
