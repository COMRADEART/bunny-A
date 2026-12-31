import { CharacterAppearanceStore } from "../character-style.server.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { refused } from "../http-io.server.ts";
import { UiThemeStore } from "../ui-theme.server.ts";
import { UI_THEMES } from "../ui-theme.ts";
import { WidgetStore } from "../widgets.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** How Bunny looks: theme, character and widgets. */
export function lookFeature(host: Host) {
  // M-A-3 T13.3 Gate H (§25): presentation only. Paired devices draw it but cannot change it.
  const appearanceStore = new CharacterAppearanceStore(host.db);
  // Visual Experience 2.0: the shared UI theme. Presentation only; paired devices read it and keep their own local look.
  const uiThemeStore = new UiThemeStore(host.db);
  // Widget Design Studio: presentation only. Paired devices read the layout and cannot write it.
  const widgetStore = new WidgetStore(host.db);

  const commands: Commands = {
    ...same(["appearance.theme", "appearance.theme_reset"], (call) => {
      // Presentation only: it never touches a Mission, Task, Agent, profile, memory, routing, consent or approval,
      // and the running Host keeps every Mission going while every window and the Notch restyle.
      if (!call.local) throw new WorkstationRequiredError("The workstation theme is changed on the workstation (Windows Host). This device can choose its own look in its settings.");
      const { expectRevision, ...preference } = call.data;
      // Present means checked: a malformed revision is refused, never treated as "no check".
      if (expectRevision !== undefined && !Number.isSafeInteger(expectRevision)) refused(() => { throw new Error("expectRevision must be an integer."); });
      const expected = typeof expectRevision === "number" ? expectRevision : null;
      const saved = call.input.action === "appearance.theme_reset"
        ? refused(() => uiThemeStore.reset(Date.now(), expected))
        : refused(() => uiThemeStore.set(preference, Date.now(), expected));
      host.manager.emit(host.db.event("appearance.theme", null, `Workstation theme: ${UI_THEMES[saved.preference.theme].name} (revision ${saved.revision}).`));
      call.extra = { data: uiThemeStore.view() };
    }),
    ...same(["widgets.layout", "widgets.reset"], (call) => {
      // Presentation only. A layout never authorizes a Mission, a voice session, a memory read or a reconciliation.
      if (!call.local) throw new WorkstationRequiredError("The widget layout is changed on the workstation (Windows Host). This device shows the workstation layout.");
      const { expectRevision, ...preference } = call.data;
      if (expectRevision !== undefined && !Number.isSafeInteger(expectRevision)) refused(() => { throw new Error("expectRevision must be an integer."); });
      const expected = typeof expectRevision === "number" ? expectRevision : null;
      const saved = call.input.action === "widgets.reset"
        ? refused(() => widgetStore.reset(Date.now(), expected))
        : refused(() => widgetStore.set(preference, Date.now(), expected));
      host.manager.emit(host.db.event("widgets.layout", null, `Widget layout: ${saved.preference.layout} (revision ${saved.revision}).`));
    }),
  };
  return { appearanceStore, uiThemeStore, widgetStore, commands };
}
