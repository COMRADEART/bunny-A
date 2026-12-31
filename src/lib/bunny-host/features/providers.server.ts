import { resolve } from "node:path";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError, registerDiagnosticSecret } from "../failure.server.ts";
import { provider, text } from "../http-io.server.ts";
import { API_KEY_SHAPE } from "../jev-secrets.server.ts";
import { probeMacLocalEcosystem, runBunnyCliPlan } from "../macos-local-bridge.server.ts";
import { remoteReadiness } from "../remote-readiness.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Accounts and settings of the models: local, hosted, the bridges to other programs, and the address for phones. */
export function providersFeature(host: Host) {

  const commands: Commands = {
    ...same(["freemesh.configure", "freemesh.attest", "freemesh.revoke", "freemesh.reverify", "freemesh.probe"], async (call) => {
      // Account attestations, re-verification and runtime endpoints are owner authority: never a paired device.
      if (!call.local) throw new WorkstationRequiredError("FreeMesh changes require the Windows owner.");
      await host.manager.freeMeshCommand(call.action, call.data);
    }),
    "ma4.configure": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Model activation requires the Windows owner.");
      host.manager.configureMA4(call.data.configuration);
    },
    "ma4.discover": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Provider discovery requires the workstation owner.");
      await host.manager.discoverMA4();
    },
    "macos.bridge.status": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Local AI ecosystem probe requires the workstation owner.");
      call.extra = { data: await probeMacLocalEcosystem() };
    },
    "bunny.cli.plan": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Bunny CLI execution requires the workstation owner.");
      const prompt = text(call.data.prompt, 4000);
      const cwd = typeof call.data.cwd === "string" && call.data.cwd.trim() ? resolve(call.data.cwd.trim()) : process.cwd();
      call.extra = { data: await runBunnyCliPlan(prompt, cwd) };
    },
    "ma4.evaluate": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Model evaluation requires the Windows owner.");
      if (call.data.confirm !== true) throw new Error("Confirm bounded synthetic model evaluation explicitly.");
      const controller = new AbortController();
      const close = () => controller.abort(); call.res.on("close", close);
      try { call.extra = { data: await host.manager.evaluateMA4(text(call.data.model, 180), controller.signal) }; }
      finally { call.res.off("close", close); }
    },
    "intelligence.configure": (call) => {
      if (!call.local) throw new WorkstationRequiredError("AI & Models settings can only be changed on the workstation (Windows Host).");
      host.manager.configureIntelligence(call.data.policy);
    },
    "intelligence.credential.save": async (call) => {
      if (call.local && typeof call.data.apiKey === "string" && API_KEY_SHAPE.test(call.data.apiKey.trim())) registerDiagnosticSecret(call.data.apiKey.trim());
      if (!call.local) throw new WorkstationRequiredError("API keys can only be managed on the workstation (Windows Host).");
      await host.manager.saveIntelligenceKey(call.data.apiKey);
    },
    "intelligence.credential.remove": (call) => {
      if (!call.local) throw new WorkstationRequiredError("API keys can only be managed on the workstation (Windows Host).");
      host.manager.removeIntelligenceKey();
    },
    "intelligence.test": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Connection tests run on the workstation (Windows Host).");
      if (call.data.decisionTest !== undefined && typeof call.data.decisionTest !== "boolean") throw new CommandRefusedError("Invalid connection test option.");
      if (call.data.decisionTest && call.data.confirmBillable !== true) throw new CommandRefusedError("A decision test is billable; confirm it explicitly.");
      await host.manager.testIntelligenceConnection(call.data.decisionTest === true);
    },
    "intelligence.laya.configure": (call) => {
      if (!call.local) throw new WorkstationRequiredError("AI & Models settings can only be changed on the workstation (Windows Host).");
      host.manager.configureLaya(call.data.enabled);
    },
    "intelligence.laya.benchmark": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Laya benchmarks run on the workstation (Windows Host).");
      // Refusals throw synchronously; the run continues on the Host and reports through the snapshot and journal.
      void host.manager.benchmarkLaya(call.data.model);
    },
    "discover": async () => {
      await host.manager.discover();
    },
    "provider.configure_path": async (call) => {
      if (!call.local)
        throw new Error("Executable paths can only be configured on the workstation.");
      await host.manager.configureProviderPath(
        provider(call.data.provider),
        call.data.path == null ? null : text(call.data.path, 2000),
      );
    },
    "remote.readiness": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Phone setup is checked only on the workstation.");
      call.extra = { data: await remoteReadiness() };
    },
    "remote.configure": (call) => {
      if (!call.local)
        throw new Error("Remote connection configuration requires workstation access.");
      if (typeof call.data.enabled !== "boolean")
        throw new Error("Invalid remote connection setting.");
      if (call.data.enabled) {
        const url = new URL(text(call.data.url, 2000));
        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.pathname !== "/" ||
          url.search ||
          url.hash
        )
          throw new Error("Expected an HTTPS origin.");
        host.manager.remoteUrl = url.origin;
      }
      host.manager.remoteConfigured = call.data.enabled;
      if (call.data.enabled) host.db.db.prepare("INSERT INTO settings(key,value) VALUES('remote_address',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(host.manager.remoteUrl);
      else host.db.db.prepare("DELETE FROM settings WHERE key='remote_address'").run();
    },
    "thermal.configure": (call) => {
      if (!call.local)
        throw new Error("Thermal policy configuration requires workstation access.");
      if (typeof call.data.autoStop !== "boolean")
        throw new Error("Explicit automatic-stop preference required.");
      host.manager.configureThermal(Number(call.data.cpuWarn), Number(call.data.gpuWarn), call.data.autoStop);
    },
  };
  return { commands };
}
