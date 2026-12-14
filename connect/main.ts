import { tailnetHost } from "../src/domain/tailnet.ts";

const key = "folio:servers";
const recent = document.querySelector<HTMLElement>("#recent")!;
const list = document.querySelector("ul")!;
const error = document.querySelector<HTMLElement>("#error")!;
const address = document.querySelector<HTMLInputElement>("#address")!;
const remember = document.querySelector<HTMLInputElement>("#remember")!;
const hosts = new Set<string>();
try {
  const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (Array.isArray(saved))
    for (const item of saved) {
      const host = typeof item === "string" && tailnetHost(item);
      if (host) hosts.add(host);
    }
} catch {
  remember.disabled = true;
}

function save() {
  try {
    localStorage.setItem(key, JSON.stringify([...hosts]));
    return true;
  } catch {
    error.textContent =
      "Browser storage is unavailable. Uncheck Remember to open without saving.";
    error.hidden = false;
    return false;
  }
}

function connect(host: string) {
  location.assign(
    "https://" + (host.includes(":") ? host : host + ":8443") + "/open"
  );
}
function render() {
  recent.hidden = hosts.size === 0;
  list.replaceChildren();
  for (const host of hosts) {
    const row = document.createElement("li");
    const open = document.createElement("button");
    open.textContent = host;
    open.onclick = () => connect(host);
    const forget = document.createElement("button");
    forget.textContent = "Forget";
    forget.setAttribute("aria-label", "Forget " + host);
    forget.onclick = () => {
      hosts.delete(host);
      if (!save()) hosts.add(host);
      render();
    };
    row.append(open, forget);
    list.append(row);
  }
}
render();
document.querySelector("form")!.onsubmit = (event) => {
  event.preventDefault();
  const host = tailnetHost(address.value);
  if (!host) {
    error.textContent =
      "Enter only the device address, such as mac.tailnet.ts.net or its HTTPS URL on port 8443 or 10000.";
    error.hidden = false;
    address.focus();
    return;
  }
  error.hidden = true;
  if (remember.checked) {
    hosts.add(host);
    if (!save()) {
      hosts.delete(host);
      return;
    }
    render();
  }
  connect(host);
};
