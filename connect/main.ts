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

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-open]"
)) {
  button.onclick = () =>
    document
      .querySelector<HTMLDialogElement>("#" + button.dataset.open)!
      .showModal();
}
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector<HTMLButtonElement>(".close")!.onclick = () =>
    dialog.close();
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      dialog.close();
  };
}

// Returning readers can open a saved computer in one click.
if (hosts.size && !location.hash)
  document.querySelector<HTMLDialogElement>("#workspace")!.showModal();

const copy = document.querySelector<HTMLButtonElement>("#copy")!;
copy.onclick = async () => {
  const instruction = document.getElementById("instruction")!;
  try {
    await navigator.clipboard.writeText(instruction.innerText.trim());
    copy.textContent = "Copied";
  } catch {
    window.getSelection()?.selectAllChildren(instruction);
    copy.textContent = "Select and copy the text above";
  }
};
document.querySelector<HTMLDialogElement>("#setup")!.onclose = () => {
  copy.textContent = "Copy setup prompt";
};

const examples = [
  [
    "Magnolias and beetles",
    "How do magnolias attract pollinators?",
    "Magnolias lure beetles with a rich, fruity scent. The flower offers a meal of pollen and a sheltered place to feed.",
    "Why beetles instead of bees?",
    "Beetles were visiting flowers long before bees became common pollinators. Magnolias still have sturdy flower parts that stand up to a beetle’s chewing.",
    "As a beetle wanders from bloom to bloom, it carries pollen on its body. Some of that pollen rubs off on the next flower.",
  ],
  [
    "The color of the sky",
    "Why is the sky blue?",
    "Sunlight contains many colors. Air molecules scatter short wavelengths of light much more strongly than long ones.",
    "Why isn’t the sky violet?",
    "Less violet light reaches us from the sun, and our eyes are less sensitive to violet than to blue.",
    "Look away from the sun and much of the light reaching your eyes has scattered through the air. That’s the blue you see.",
  ],
  [
    "Inside a database",
    "How does an index speed up a search?",
    "Imagine looking up a name in a sorted directory. You can skip whole sections because you know which letters come first.",
    "What does that cost when I add a row?",
    "The database also has to put the new entry in the right place in each index. More indexes mean more work on every insert.",
    "A database index uses the same idea. It stores keys in order alongside pointers to the rows they describe.",
  ],
];
const sessions = document.getElementById("sessions")!;
const follow = document.querySelector<HTMLDetailsElement>("#follow")!;
function show(index: number) {
  const [label, topic, answer, question, reply, after] = examples[index];
  document.getElementById("crumb")!.textContent = label;
  document.getElementById("topic")!.textContent = topic;
  document.getElementById("answer")!.textContent = answer;
  follow.open = false;
  follow.querySelector("span")!.textContent = question;
  follow.querySelector("p")!.textContent = reply;
  document.getElementById("after")!.textContent = after;
  for (const button of sessions.querySelectorAll("button"))
    button.setAttribute(
      "aria-pressed",
      String(button === sessions.children[index])
    );
}
for (const [i, [label]] of examples.entries()) {
  const button = document.createElement("button");
  button.textContent = label;
  button.onclick = () => show(i);
  sessions.append(button);
}
document.getElementById("reset")!.onclick = () => show(0);
show(0);
