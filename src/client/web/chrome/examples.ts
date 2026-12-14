import type { Example } from "../../../domain/example.ts";
import deep from "../examples/deep.md?raw";
import offline from "../examples/offline.md?raw";
import queue from "../examples/queue.md?raw";
import service from "../examples/service.md?raw";

export const examples: Example[] = [
  {
    title: "When will the queue drain?",
    followUpAt: "Five workers leave",
    markdown: queue,
  },
  {
    title: "Two devices, one paragraph",
    followUpAt: "After receiving",
    markdown: offline,
  },
  {
    title: "Should we split the service?",
    followUpAt: "A database-backed",
    markdown: service,
    thread: { at: "Suppose the worker crashes", pairs: deep },
  },
];
