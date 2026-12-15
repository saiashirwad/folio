import type { Html } from "@effect/ui/html";
import {
  ArrowUp,
  Combine,
  CornerDownRight,
  GitBranch,
  ListPlus,
  Ellipsis,
  History,
  Trash2,
  MessageCircle,
  Pencil,
  RotateCw,
  Square,
  Archive,
  ArchiveRestore,
  BookOpen,
  Bot,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CodeXml,
  Folder,
  ImageDown,
  ImageOff,
  Lightbulb,
  Link,
  ListTree,
  MessageCircleQuestionMark,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sun,
  TextAlignStart,
  X,
} from "lucide";

const icons = {
  "arrow-up": ArrowUp,
  combine: Combine,
  "corner-down-right": CornerDownRight,
  "git-branch": GitBranch,
  "list-plus": ListPlus,
  ellipsis: Ellipsis,
  history: History,
  trash: Trash2,
  "message-circle": MessageCircle,
  pencil: Pencil,
  "rotate-cw": RotateCw,
  square: Square,

  archive: Archive,
  "archive-restore": ArchiveRestore,
  "book-open": BookOpen,
  bot: Bot,
  "chart-no-axes-combined": ChartNoAxesCombined,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  "code-xml": CodeXml,
  folder: Folder,
  "image-down": ImageDown,
  "image-off": ImageOff,
  lightbulb: Lightbulb,
  link: Link,
  "list-tree": ListTree,
  "message-circle-question-mark": MessageCircleQuestionMark,
  monitor: Monitor,
  moon: Moon,
  palette: Palette,
  "panel-left": PanelLeft,
  "pen-line": PenLine,
  plus: Plus,
  "rotate-ccw": RotateCcw,
  search: Search,
  "settings-2": Settings2,
  "sliders-horizontal": SlidersHorizontal,
  sun: Sun,
  "text-align-start": TextAlignStart,
  x: X,
};

export function icon<M>(h: Html.H<M>, name: keyof typeof icons) {
  return h.svg
    .attr("class", "lucide lucide-" + name)
    .attr("viewBox", "0 0 24 24")
    .attr("width", "24")
    .attr("height", "24")
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-width", "2")
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("aria-hidden", "true")
    .children(
      icons[name].map(([tag, attributes]) =>
        h[tag as "path"].attrs(attributes as Record<string, string>)
      )
    );
}
