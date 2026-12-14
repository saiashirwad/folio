import { tailnetHost } from "../src/domain/tailnet.ts";

const key = "folio:servers";
const recent = document.querySelector<HTMLElement>("#recent")!;
const list = document.querySelector("ul")!;
const error = document.querySelector<HTMLElement>("#error")!;
const address = document.querySelector<HTMLInputElement>("#address")!;
const remember = document.querySelector<HTMLInputElement>("#remember")!;
const ports = document.querySelector<HTMLElement>("#ports")!;
address.oninput = () => {
  ports.hidden = true;
  error.hidden = true;
};
let hosts = new Set<string>();
let stored: string | null = null;
try {
  stored = localStorage.getItem(key);
} catch {
  remember.disabled = true;
}
try {
  const saved: unknown = JSON.parse(stored ?? "[]");
  if (Array.isArray(saved))
    for (const item of saved) {
      const host = typeof item === "string" && tailnetHost(item);
      if (host) hosts.add(host);
    }
} catch {
  // A damaged list starts over. The next save replaces it.
}

function save(next: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...next]));
    return true;
  } catch {
    error.textContent =
      "Browser storage is unavailable. Uncheck Remember to open without saving.";
    error.hidden = false;
    return false;
  }
}

function choosePort(host: string) {
  address.value = host;
  error.hidden = true;
  ports.hidden = false;
  ports.querySelector("button")!.focus();
}

function connect(host: string) {
  location.assign("https://" + host + "/open");
}
function render() {
  recent.hidden = hosts.size === 0;
  list.replaceChildren();
  for (const host of hosts) {
    const row = document.createElement("li");
    const open = document.createElement("button");
    open.textContent = host;
    open.onclick = () => {
      if (host.includes(":")) return connect(host);
      remember.checked = true;
      choosePort(host);
    };
    const forget = document.createElement("button");
    forget.textContent = "Forget";
    forget.setAttribute("aria-label", "Forget " + host);
    forget.onclick = () => {
      hosts.delete(host);
      if (!save(hosts)) hosts.add(host);
      else if (address.value === host) {
        ports.hidden = true;
        remember.checked = false;
        address.value = "";
      }
      render();
    };
    row.append(open, forget);
    list.append(row);
  }
}
render();
document.querySelector("form")!.onsubmit = (event) => {
  event.preventDefault();
  const port =
    event.submitter instanceof HTMLButtonElement && event.submitter.value;
  const host = tailnetHost(port ? address.value + ":" + port : address.value);
  if (!host) {
    error.textContent =
      "Enter only the device address, such as mac.tailnet.ts.net or its HTTPS URL on port 8443 or 10000.";
    error.hidden = false;
    address.focus();
    return;
  }
  error.hidden = true;
  if (!host.includes(":")) return choosePort(host);
  if (remember.checked) {
    const next = new Set(hosts);
    next.delete(host.split(":")[0]);
    next.add(host);
    if (!save(next)) return;
    hosts = next;
    ports.hidden = true;
    address.value = host;
    render();
  }
  connect(host);
};
