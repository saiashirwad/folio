// The frame around the reader: sidebar, bar, settings and appearance.
import { Component, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema, Stream } from "effect";

import { Ask } from "../../../domain/contract.ts";
import { Preferences } from "../../../domain/preferences.ts";
import { Bar, CopyLink, FindReadingAnchor, LayoutRequest } from "./bar.ts";
import {
  ApplyAppearance,
  dark,
  Scheme,
  schemeOf,
  StoredPreferences,
} from "./preferences.ts";
import { BarData, SidebarData } from "./projection.ts";
import { JumpToSection } from "./reading-map.ts";
import { Settings } from "./settings.ts";
import { Sidebar } from "./sidebar.ts";

const Provider = Ask.input.fields.provider;

export const ChromeProps = Schema.Struct({
  sidebar: SidebarData,
  bar: BarData,
  provider: Provider,
  model: Schema.String,
  // From restoreAppearance() at startup. The chrome owns them afterwards.
  initialPreferences: Preferences,
  initialWide: Schema.Boolean,
  initialDark: Schema.Boolean,
});

export const ChromeEvents = UiSchema.TaggedEnum({
  RequestedZoom: { id: Schema.String },
  RequestedNewTopic: {},
  RequestedArchive: { id: Schema.String },
  RequestedExample: { title: Schema.String },
  RequestedLayout: LayoutRequest,
  RequestedProvider: { provider: Provider },
  RequestedModel: { model: Schema.String },
  // For renderers that draw with the palette, such as code and diagrams.
  ChangedAppearance: { preferences: Preferences, scheme: Scheme },
});

// Matches the sidebar breakpoint in style.css. Below it the sidebar overlays
// the page.
export const wide = "(min-width: 760px)";

const ChromeMessage = UiSchema.TaggedEnum({
  ChangedViewport: { wide: Schema.Boolean },
  ChangedColorScheme: { dark: Schema.Boolean },
  // Picked here or saved by another tab.
  ChangedPreferences: { preferences: Preferences },
  ToggledSidebar: {},
  ClickedScrim: {},
  ZoomedSidebar: { id: Schema.String },
  ZoomedBar: { id: Schema.String },
  RequestedNewTopic: {},
  RequestedArchive: { id: Schema.String },
  RequestedExample: { title: Schema.String },
  RequestedSettings: {},
  RequestedCloseSettings: {},
  RequestedProvider: { provider: Provider },
  RequestedModel: { model: Schema.String },
  RequestedLayout: LayoutRequest,
});

const ChromeDef = Html.component({
  name: "Chrome",
  props: ChromeProps,
  model: Schema.Struct({
    side: Schema.Boolean,
    wide: Schema.Boolean,
    settings: Schema.Boolean,
    preferences: Preferences,
    systemDark: Schema.Boolean,
  }),
  message: ChromeMessage,
  events: ChromeEvents,
  // The reader's page, and whatever floats over the frame.
  slots: ["page", "overlay"],
});

const appearance = ChromeDef.update(($) => {
  const { preferences, systemDark } = $.model;
  const scheme = schemeOf(preferences, systemDark);
  return $.run(ApplyAppearance.make({ preferences, scheme })).emit(
    ChromeEvents.ChangedAppearance({ preferences, scheme })
  );
});

// Picking somewhere to go puts the overlaid sidebar away.
const closeOverlay = ChromeDef.update(($) =>
  $.evolve({ side: $.model.wide && $.model.side })
);

export const ChromeNoDeps = ChromeDef.make({
  init: ({ props }) => ({
    side: props.initialWide,
    wide: props.initialWide,
    settings: false,
    preferences: props.initialPreferences,
    systemDark: props.initialDark,
  }),
  update: {
    ChangedViewport: ($, { wide: matches }) =>
      $.model.wide === matches
        ? $.model
        : $.evolve({ wide: matches, side: matches }),
    ChangedColorScheme: ($, { dark: matches }) => {
      if (matches === $.model.systemDark) return $.model;
      if ($.model.preferences.mode !== "system")
        return $.evolve({ systemDark: matches });
      return $.combine((at) => at.evolve({ systemDark: matches }), appearance);
    },
    ChangedPreferences: ($, { preferences }) =>
      $.combine((at) => at.evolve({ preferences }), appearance),
    ToggledSidebar: ($) => $.evolve({ side: !$.model.side }),
    ClickedScrim: ($) => $.evolve({ side: false }),
    ZoomedSidebar: ($, { id }) =>
      $.combine(closeOverlay).emit(ChromeEvents.RequestedZoom({ id })),
    ZoomedBar: ($, { id }) => $.emit(ChromeEvents.RequestedZoom({ id })),
    RequestedNewTopic: ($) =>
      $.combine(closeOverlay).emit(ChromeEvents.RequestedNewTopic()),
    RequestedExample: ($, { title }) =>
      $.combine(closeOverlay).emit(ChromeEvents.RequestedExample({ title })),
    RequestedArchive: ($, { id }) =>
      $.emit(ChromeEvents.RequestedArchive({ id })),
    RequestedSettings: ($) => $.evolve({ settings: true }),
    RequestedCloseSettings: ($) => $.evolve({ settings: false }),
    RequestedProvider: ($, { provider }) =>
      $.emit(ChromeEvents.RequestedProvider({ provider })),
    RequestedModel: ($, { model }) =>
      $.emit(ChromeEvents.RequestedModel({ model })),
    RequestedLayout: ($, { _tag, ...request }) =>
      $.emit(ChromeEvents.RequestedLayout(request)),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(wide, (matches) =>
      ChromeMessage.ChangedViewport({ wide: matches })
    ),
    HtmlSubscription.onMediaQuery(dark, (matches) =>
      ChromeMessage.ChangedColorScheme({ dark: matches })
    ),
    Subscription.make(
      "chrome/storedPreferences",
      Stream.unwrap(Effect.service(StoredPreferences)).pipe(
        Stream.map((preferences) =>
          ChromeMessage.ChangedPreferences({ preferences })
        )
      )
    ),
  ],
  view: (h, model) => {
    const { sidebar, bar, provider } = h.props;
    return h.div.class("app", model.side && "side-open").children(
      Sidebar(h, {
        props: sidebar,
        onEmit: {
          RequestedZoom: ({ id }) => ChromeMessage.ZoomedSidebar({ id }),
          RequestedNewTopic: () => ChromeMessage.RequestedNewTopic(),
          RequestedArchive: ({ id }) => ChromeMessage.RequestedArchive({ id }),
          RequestedExample: ({ title }) =>
            ChromeMessage.RequestedExample({ title }),
          RequestedSettings: () => ChromeMessage.RequestedSettings(),
        },
      }),
      h.button
        .class("scrim")
        .attrs({ "aria-label": "Close outlines", tabindex: "-1" })
        .on("click", ChromeMessage.ClickedScrim()),
      h.main(
        Bar(h, {
          props: { ...bar, side: model.side },
          onEmit: {
            ToggledSidebar: () => ChromeMessage.ToggledSidebar(),
            RequestedZoom: ({ id }) => ChromeMessage.ZoomedBar({ id }),
            RequestedNewTopic: () => ChromeMessage.RequestedNewTopic(),
            RequestedLayout: ({ _tag, ...request }) =>
              ChromeMessage.RequestedLayout(request),
          },
        }),
        h.slots.page
      ),
      h.slots.overlay,
      Settings(h, {
        props: {
          open: model.settings,
          preferences: model.preferences,
          scheme: schemeOf(model.preferences, model.systemDark),
          provider,
          model: h.props.model,
        },
        onEmit: {
          RequestedClose: () => ChromeMessage.RequestedCloseSettings(),
          RequestedPreferences: ({ preferences }) =>
            ChromeMessage.ChangedPreferences({ preferences }),
          RequestedProvider: ({ provider: next }) =>
            ChromeMessage.RequestedProvider({ provider: next }),
          RequestedModel: ({ model: next }) =>
            ChromeMessage.RequestedModel({ model: next }),
        },
      })
    );
  },
});

export const Chrome = ChromeNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ApplyAppearance.layer,
      CopyLink.layer,
      FindReadingAnchor.layer,
      JumpToSection.layer
    )
  )
);
