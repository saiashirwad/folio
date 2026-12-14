import { Schema } from "effect";
import { Ask } from "../../domain/contract.ts";
import type { Ports } from "../state/store.ts";

const block = (id: string) =>
  document.querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]');

export const browserPorts: Ports = {
  async ask(request, signal) {
    const res = await fetch("/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify(request),
    });
    const data = await res.json();
    if (!res.ok) throw Error(Schema.decodeUnknownSync(Ask.failure)(data).error);
    return Schema.decodeUnknownSync(Ask.output)(data);
  },
  confirm: (message) => confirm(message),
  alert: (message) => alert(message),
  reveal(id) {
    requestAnimationFrame(() =>
      block(id)?.scrollIntoView({ block: "nearest" }),
    );
  },
  scrollTop: () => document.querySelector("main")?.scrollTop || 0,
  scrollTo(top) {
    requestAnimationFrame(() =>
      document.querySelector("main")?.scrollTo(0, top),
    );
  },
};
