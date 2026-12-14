import { Schema } from "effect";

export const themeNames = [
  "T3 Code",
  "T3 Chat",
  "Grove",
  "Ocean",
  "Ember",
  "Iris",
] as const;
const Theme = Schema.Literals(themeNames);
export const Preferences = Schema.Struct({
  mode: Schema.Literals(["system", "light", "dark"]),
  light: Theme,
  dark: Theme,
  size: Schema.Literals([15, 16.5, 18, 20]),
  width: Schema.Literals([700, 824, 980]),
  tint: Schema.Boolean,
  wrap: Schema.Boolean,
  layout: Schema.Literals(["Steps", "Flat", "Focus"]),
});
export type Preferences = typeof Preferences.Type;
export const defaults: Preferences = {
  mode: "system",
  light: "T3 Code",
  dark: "T3 Code",
  size: 16.5,
  width: 824,
  tint: true,
  wrap: false,
  layout: "Steps",
};
