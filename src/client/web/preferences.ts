import { Effect, Schema } from "effect";

import { defaults, Preferences } from "../../domain/preferences.ts";
import { layoutAtom, storageFullAtom } from "../state/atoms.ts";
import type { Store } from "../state/store.ts";
import {
  paletteAtom,
  preferencesAtom,
  schemeAtom,
  systemDarkAtom,
} from "../state/themes.ts";

const key = "folio:preferences:v1";
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Preferences));
export function bindPreferences({ registry }: Store) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const syncMode = () => registry.set(systemDarkAtom, media.matches);
  syncMode();
  media.addEventListener("change", syncMode);
  const restore = () =>
    Effect.runSync(
      Effect.try(() => decode(localStorage.getItem(key))).pipe(
        Effect.orElseSucceed(() => defaults)
      )
    );
  registry.set(preferencesAtom, restore());
  registry.set(layoutAtom, registry.get(preferencesAtom).layout);
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null)
      registry.set(preferencesAtom, restore());
  });
  const root = document.documentElement;
  registry.subscribe(
    preferencesAtom,
    (p) => {
      root.style.setProperty("--reading-width", p.width + "px");
      root.style.setProperty("--reading-size", p.size + "px");
      root.dataset.tint = String(p.tint);
      root.dataset.wrap = String(p.wrap);
      Effect.runSync(
        Effect.try(() => {
          const value = JSON.stringify(p);
          if (localStorage.getItem(key) !== value)
            localStorage.setItem(key, value);
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() => registry.set(storageFullAtom, true))
          )
        )
      );
    },
    { immediate: true }
  );
  registry.subscribe(
    paletteAtom,
    (palette) => {
      root.style.colorScheme = registry.get(schemeAtom);
      for (const [role, value] of Object.entries(palette))
        root.style.setProperty("--" + role, value);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", palette.bg);
    },
    { immediate: true }
  );
}
