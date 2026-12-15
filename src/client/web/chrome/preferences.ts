// The browser adapter for this device's appearance and reading preferences.
import { Command } from "@effect/ui";
import { Context, Effect, Schema, Stream } from "effect";

import { defaults, Preferences } from "../../../domain/preferences.ts";
import { themes } from "./themes.ts";

export const Scheme = Schema.Literals(["light", "dark"]);
export type Scheme = typeof Scheme.Type;

export const schemeOf = ({ mode }: Preferences, systemDark: boolean): Scheme =>
  mode === "system" ? (systemDark ? "dark" : "light") : mode;

export const paletteOf = (preferences: Preferences, scheme: Scheme) =>
  themes[preferences[scheme]][scheme];

export const dark = "(prefers-color-scheme: dark)";
const key = "folio:preferences:v1";
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Preferences));

const loadPreferences = () =>
  Effect.runSync(
    Effect.try(() => decode(localStorage.getItem(key))).pipe(
      Effect.orElseSucceed(() => defaults)
    )
  );

function apply(preferences: Preferences, scheme: Scheme) {
  const root = document.documentElement;
  const palette = paletteOf(preferences, scheme);
  root.style.setProperty("--reading-width", preferences.width + "px");
  root.style.setProperty("--reading-size", preferences.size + "px");
  root.dataset.wrap = String(preferences.wrap);
  root.style.colorScheme = scheme;
  root.dataset.scheme = scheme;
  for (const [role, value] of Object.entries(palette))
    root.style.setProperty("--" + role, value);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", palette.bg);
}

// Call before mounting: the stylesheet has no colors of its own, so this themes
// the first paint. The result is the chrome's `initialPreferences`.
export function restoreAppearance() {
  const preferences = loadPreferences();
  apply(preferences, schemeOf(preferences, matchMedia(dark).matches));
  return preferences;
}

export class ApplyAppearance extends Command.Service<ApplyAppearance>()(
  "chrome/ApplyAppearance",
  { args: { preferences: Preferences, scheme: Scheme } }
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ preferences, scheme }) =>
      Effect.sync(() => apply(preferences, scheme)).pipe(
        // A failed write costs only the preference, so it raises no warning.
        Effect.andThen(
          Effect.ignore(
            Effect.try(() => {
              const value = JSON.stringify(preferences);
              if (localStorage.getItem(key) !== value)
                localStorage.setItem(key, value);
            })
          )
        )
      )
    )
  );
}

// Preferences another tab saved.
export const StoredPreferences = Context.Reference<Stream.Stream<Preferences>>(
  "chrome/StoredPreferences",
  {
    defaultValue: () =>
      typeof window === "undefined"
        ? Stream.empty
        : Stream.fromEventListener<StorageEvent>(window, "storage").pipe(
            Stream.filter((event) => event.key === key || event.key === null),
            Stream.map(loadPreferences)
          ),
  }
);
