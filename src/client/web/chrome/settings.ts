import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Option, Schema } from "effect";

import { Ask, providers } from "../../../domain/contract.ts";
import {
  defaults,
  Preferences,
  themeNames,
} from "../../../domain/preferences.ts";
import { icon } from "../icons.ts";
import { Scheme } from "./preferences.ts";
import { themes } from "./themes.ts";

const Provider = Ask.input.fields.provider;

export const SettingsEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
  RequestedPreferences: { preferences: Preferences },
  RequestedProvider: { provider: Provider },
  RequestedModel: { model: Schema.String },
});

const Section = Schema.Literals(["Appearance", "Reading", "Agents"]);
const Mode = Preferences.fields.mode;
const Theme = Preferences.fields.light;

const SettingsMessage = UiSchema.TaggedEnum({
  ClickedClose: {},
  CancelledDialog: {},
  ClosedDialog: {},
  ClickedSection: { section: Section },
  ClickedMode: { mode: Mode },
  ClickedTheme: { name: Theme },
  ClickedResetAppearance: {},
  PickedSize: { value: Schema.String },
  PickedWidth: { value: Schema.String },
  PickedStartupLayout: { value: Schema.String },
  ToggledWrap: { checked: Schema.Boolean },
  ClickedResetReading: {},
  PickedProvider: { value: Schema.String },
  UpdatedModel: { value: Schema.String },
  BlurredModel: {},
  ClickedResetModel: {},
});

const sections = [
  ["Appearance", "palette"],
  ["Reading", "book-open"],
  ["Agents", "bot"],
] as const;
const modes = [
  ["system", "monitor"],
  ["light", "sun"],
  ["dark", "moon"],
] as const;

const decodePreferences = Schema.decodeUnknownOption(Preferences);
const decodeProvider = Schema.decodeUnknownOption(Provider);

const SettingsDef = Html.component({
  name: "Settings",
  props: Schema.Struct({
    open: Schema.Boolean,
    preferences: Preferences,
    scheme: Scheme,
    provider: Provider,
    model: Schema.String,
  }),
  model: Schema.Struct({ section: Section }),
  message: SettingsMessage,
  events: SettingsEvents,
});

const request = (changes: Record<string, unknown>) =>
  SettingsDef.update(($) =>
    Option.match(decodePreferences({ ...$.props.preferences, ...changes }), {
      onNone: () => $.model,
      onSome: (preferences) =>
        $.emit(SettingsEvents.RequestedPreferences({ preferences })),
    })
  );

export const Settings = SettingsDef.make({
  init: () => ({ section: "Appearance" }),
  update: {
    ClickedClose: ($) => $.emit(SettingsEvents.RequestedClose()),
    CancelledDialog: ($) => $.emit(SettingsEvents.RequestedClose()),
    // The browser can close a modal it was not allowed to cancel.
    ClosedDialog: ($) =>
      $.props.open ? $.emit(SettingsEvents.RequestedClose()) : $.model,
    ClickedSection: ($, { section }) => $.evolve({ section }),
    ClickedMode: ($, { mode }) => $.combine(request({ mode })),
    ClickedTheme: ($, { name }) =>
      $.combine(request({ [$.props.scheme]: name })),
    ClickedResetAppearance: ($) =>
      $.combine(
        request({
          light: defaults.light,
          dark: defaults.dark,
          mode: defaults.mode,
        })
      ),
    PickedSize: ($, { value }) => $.combine(request({ size: Number(value) })),
    PickedWidth: ($, { value }) => $.combine(request({ width: Number(value) })),
    PickedStartupLayout: ($, { value }) =>
      $.combine(request({ layout: value })),
    ToggledWrap: ($, { checked }) => $.combine(request({ wrap: checked })),
    ClickedResetReading: ($) =>
      $.combine(
        request({
          size: defaults.size,
          width: defaults.width,
          wrap: defaults.wrap,
          layout: defaults.layout,
        })
      ),
    PickedProvider: ($, { value }) =>
      Option.match(decodeProvider(value), {
        onNone: () => $.model,
        onSome: (provider) =>
          $.emit(SettingsEvents.RequestedProvider({ provider })),
      }),
    UpdatedModel: ($, { value }) =>
      $.emit(SettingsEvents.RequestedModel({ model: value })),
    BlurredModel: ($) =>
      $.emit(
        SettingsEvents.RequestedModel({
          model: $.props.model.trim() || providers[$.props.provider].model,
        })
      ),
    ClickedResetModel: ($) =>
      $.emit(
        SettingsEvents.RequestedModel({
          model: providers[$.props.provider].model,
        })
      ),
  },
  view: (h, { section }) => {
    const { open, preferences: p, scheme, provider, model } = h.props;
    const appearance = () => [
      h.h2("Appearance"),
      h.div.class("modes").children(
        modes.map(([mode, name]) =>
          h.button
            .key(mode)
            .attr("aria-pressed", `${p.mode === mode}`)
            .on("click", SettingsMessage.ClickedMode({ mode }))
            .children(icon(h, name), mode[0].toUpperCase() + mode.slice(1))
        )
      ),
      h.h3((scheme === "dark" ? "Dark" : "Light") + " theme"),
      h.div.class("themes").children(
        themeNames.map((name) => {
          const t = themes[name][scheme];
          return h.button
            .key(name)
            .attr("aria-pressed", `${name === p[scheme]}`)
            .on("click", SettingsMessage.ClickedTheme({ name }))
            .children(
              h.span
                .class("swatch")
                .style({ background: t.bg, borderColor: t.line })
                .children(
                  h.i.style({ background: t.side, borderColor: t.line }),
                  h.i.style({ background: t.ink }),
                  h.i.style({ background: t.dim }),
                  h.i.style({ background: t.accent })
                ),
              h.span(name, name === p[scheme] && icon(h, "check"))
            );
        })
      ),
      h.p(
        "Light and dark remember separate themes on this device. System follows your device’s appearance."
      ),
      h.button
        .class("reset")
        .on("click", SettingsMessage.ClickedResetAppearance())
        .children("Reset appearance"),
    ];
    const option = (value: string, label = value) =>
      h.option.key(value).attr("value", value).children(label);
    const reading = () => [
      h.h2("Reading"),
      h.div
        .class("sample")
        .children("A good model makes a prediction you can test."),
      h.label.children(
        "Text size",
        h.select
          .on("change", ({ value }) => SettingsMessage.PickedSize({ value }))
          .children([15, 16.5, 18, 20].map((n) => option(String(n), n + " px")))
          .value(String(p.size))
      ),
      h.label.children(
        "Page width",
        h.select
          .on("change", ({ value }) => SettingsMessage.PickedWidth({ value }))
          .children(
            option("700", "Narrow"),
            option("824", "Standard"),
            option("980", "Wide")
          )
          .value(String(p.width))
      ),
      h.label.children(
        "Layout on startup",
        h.select
          .on("change", ({ value }) =>
            SettingsMessage.PickedStartupLayout({ value })
          )
          .children(option("Steps"), option("Flat"), option("Focus"))
          .value(p.layout)
      ),
      h.label.children(
        "Wrap code lines",
        h.input
          .attr("type", "checkbox")
          .checked(p.wrap)
          .on("change", ({ checked }) =>
            SettingsMessage.ToggledWrap({ checked })
          )
      ),
      h.button
        .class("reset")
        .on("click", SettingsMessage.ClickedResetReading())
        .children("Reset reading"),
    ];
    const agents = () => [
      h.h2("Agents"),
      h.p(
        "These choices apply to this project in this browser. Changes here also update the Ask composer."
      ),
      h.label.children(
        "Provider",
        h.select
          .on("change", ({ value }) =>
            SettingsMessage.PickedProvider({ value })
          )
          .children(
            Provider.literals.map((id) => option(id, providers[id].label))
          )
          .value(provider)
      ),
      h.label.children(
        "Model",
        h.input
          .attrs({ type: "text", spellcheck: "false" })
          .value(model)
          .on("input", ({ value }) => SettingsMessage.UpdatedModel({ value }))
          .on("blur", SettingsMessage.BlurredModel())
      ),
      h.button
        .class("reset")
        .on("click", SettingsMessage.ClickedResetModel())
        .children("Reset model"),
      h.h3("Project access"),
      h.p(
        "Quick asks are read-only. For code changes, enable a new worktree in the Codex composer for that request."
      ),
    ];
    return h.dialog
      .class("settings")
      .attr("aria-label", "Settings")
      .modal(open)
      .on("cancel", SettingsMessage.CancelledDialog())
      .on("close", SettingsMessage.ClosedDialog())
      .children(
        h.header(
          h.strong("Settings"),
          h.button
            .attr("aria-label", "Close settings")
            .on("click", SettingsMessage.ClickedClose())
            .children(icon(h, "x"))
        ),
        h.div.class("settings-body").children(
          h.nav.attr("aria-label", "Settings sections").children(
            sections.map(([label, name]) =>
              h.button
                .key(label)
                .attr("aria-pressed", `${label === section}`)
                .on("click", SettingsMessage.ClickedSection({ section: label }))
                .children(icon(h, name), label)
            )
          ),
          h.section
            .key(section)
            .children(
              section === "Appearance"
                ? appearance()
                : section === "Reading"
                  ? reading()
                  : agents()
            )
        )
      );
  },
});
