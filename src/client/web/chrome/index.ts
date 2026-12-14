// The Effect UI chrome. Node can import this: the bundled example documents
// are in ./examples.ts and the two stylesheets stay with the integrator.
export { Bar, BarEvents, CopyLink, FindReadingAnchor } from "./bar.ts";
export { Breadcrumbs, BreadcrumbsEvents } from "./breadcrumbs.ts";
export {
  Chrome,
  ChromeEvents,
  ChromeNoDeps,
  ChromeProps,
  wide,
} from "./chrome.ts";
export {
  ApplyAppearance,
  dark,
  paletteOf,
  restoreAppearance,
  schemeOf,
  StoredPreferences,
  type Scheme,
} from "./preferences.ts";
export {
  backLevel,
  indexTree,
  line,
  projectBar,
  projectSidebar,
  type ChromeIndex,
  type Layout,
} from "./projection.ts";
export { JumpToSection, ReadingMap } from "./reading-map.ts";
export { Settings, SettingsEvents } from "./settings.ts";
export { Sidebar, SidebarEvents } from "./sidebar.ts";
export { themes } from "./themes.ts";
