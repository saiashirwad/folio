// @effect-diagnostics experimentalApiUsage:off -- @effect/ui is experimental.
import type { Html } from "@effect/ui/html";

// Path data from Lucide 1.91.0 (see public/lucide-LICENSE.txt).
const paths = {
  "sliders-horizontal": [
    "M10 5H3",
    "M12 19H3",
    "M14 3v4",
    "M16 17v4",
    "M21 12h-9",
    "M21 19h-5",
    "M21 5h-7",
    "M8 10v4",
    "M8 12H3",
  ],
  "chevron-down": ["m6 9 6 6 6-6"],
  lightbulb: [
    "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5",
    "M9 18h6",
    "M10 22h4",
  ],
  "pen-line": [
    "M13 21h8",
    "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
  ],
  "text-align-start": ["M21 5H3", "M15 12H3", "M17 19H3"],
  "message-circle-question-mark": [
    "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719",
    "M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5",
    "M12 17h.01",
  ],
};

export const icon = <M>(h: Html.H<M>, name: keyof typeof paths) =>
  h.svg
    .class("lucide", "lucide-" + name)
    .attrs({
      viewBox: "0 0 24 24",
      width: "24",
      height: "24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(paths[name].map((d) => h.path.attr("d", d)));
