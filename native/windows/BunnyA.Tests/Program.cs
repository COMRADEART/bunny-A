using System.Text.Json;
using BunnyA.Services;

// MA5-S2 Phase 2: deterministic checks of the notch's Host-state mapping. Exit code = number of failures.
var failures = 0;
void Check(string name, bool ok, string detail = "")
{
    Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}{(ok || detail.Length == 0 ? "" : $" — {detail}")}");
    if (!ok) failures++;
}
void Eq<T>(string name, T expected, T actual) => Check(name, EqualityComparer<T>.Default.Equals(expected, actual), $"expected {expected}, got {actual}");
JsonElement J(string json) => JsonDocument.Parse(json).RootElement.Clone();
const long Now = 1_800_000_000_000;

// ── Personal slots: the Host presentation state, never a guess ───────────────────────────────────
var presentation = new Dictionary<string, NotchState>
{
    ["UNASSIGNED"] = NotchState.Idle, ["IDLE"] = NotchState.Idle, ["PLANNING"] = NotchState.Planning, ["RESEARCHING"] = NotchState.Executing,
    ["CODING"] = NotchState.Executing, ["TESTING"] = NotchState.Executing, ["FILE_WORK"] = NotchState.Executing, ["ACTIVE"] = NotchState.Executing,
    ["VERIFYING"] = NotchState.Executing, ["WAITING"] = NotchState.Queued, ["WAITING_FOR_USER"] = NotchState.WaitingForUser, ["PAUSED"] = NotchState.Paused,
    ["COMPLETED"] = NotchState.Completed, ["VERIFIED"] = NotchState.Completed, ["FAILED"] = NotchState.Failed, ["STOPPED"] = NotchState.Canceled,
    ["RECOVERING"] = NotchState.Recovering, ["UNKNOWN"] = NotchState.Unknown, ["OFFLINE"] = NotchState.Disconnected, ["SOMETHING_NEW"] = NotchState.Unknown,
};
foreach (var (state, expected) in presentation)
    Eq($"presentation {state}", expected, NotchModel.FromPresentation(J("{\"presentation\":{\"state\":\"" + state + "\",\"basis\":{\"kind\":\"agent-state\"}}}")));
Eq("pending approvals override the presentation state", NotchState.WaitingForApproval,
    NotchModel.FromPresentation(J("""{"presentation":{"state":"ACTIVE"},"attention":{"pendingApprovals":1}}""")));
Eq("a Coordinator on a member's team step is delegating", NotchState.Delegating,
    NotchModel.FromPresentation(J("""{"agent":{"team":true},"presentation":{"state":"ACTIVE","basis":{"kind":"team-step","role":"implementer"}}}""")));
Eq("a single Agent on a team-step basis still executes", NotchState.Executing,
    NotchModel.FromPresentation(J("""{"agent":{"team":false},"presentation":{"state":"ACTIVE","basis":{"kind":"team-step","role":"implementer"}}}""")));

// ── Team members: working only while the Host reports the current step running or verifying ───────
Eq("Planner PLANNING with a pending step is queued, not planning", NotchState.Queued,
    NotchModel.FromTeamAgent(J("""{"state":"PLANNING","current":{"kind":"plan","state":"pending"}}"""), false));
Eq("running plan step", NotchState.Planning, NotchModel.FromTeamAgent(J("""{"state":"PLANNING","current":{"kind":"plan","state":"running"}}"""), false));
Eq("running model step", NotchState.Thinking, NotchModel.FromTeamAgent(J("""{"state":"RUNNING","current":{"kind":"generate_html","state":"running"}}"""), false));
Eq("running Host step", NotchState.Executing, NotchModel.FromTeamAgent(J("""{"state":"RUNNING","current":{"kind":"write_file","state":"running"}}"""), false));
Eq("verifying step", NotchState.Executing, NotchModel.FromTeamAgent(J("""{"state":"VERIFYING","current":{"kind":"verify_output","state":"verifying"}}"""), false));
Eq("waiting for another agent", NotchState.Queued, NotchModel.FromTeamAgent(J("""{"state":"WAITING_FOR_DEPENDENCY","current":{"kind":"review","state":"pending"}}"""), false));
Eq("waiting for the owner's approval", NotchState.WaitingForApproval, NotchModel.FromTeamAgent(J("""{"state":"WAITING_FOR_USER"}"""), true));
Eq("waiting for the owner, no approval pending", NotchState.WaitingForUser, NotchModel.FromTeamAgent(J("""{"state":"WAITING_FOR_USER"}"""), false));
Eq("Coordinator in plan review waits for the owner's approval", NotchState.WaitingForApproval,
    NotchModel.FromTeamAgent(J("""{"state":"VERIFYING","team":{"role":"coordinator"}}"""), true));
Eq("member waiting on others while the plan is reviewed is still queued", NotchState.Queued,
    NotchModel.FromTeamAgent(J("""{"state":"WAITING_FOR_DEPENDENCY","team":{"role":"tester"},"current":{"state":"pending"}}"""), true));
Eq("Coordinator after approval, members running", NotchState.Queued,
    NotchModel.FromTeamAgent(J("""{"state":"RUNNING","team":{"role":"coordinator"}}"""), false));
Eq("Coordinator not started yet waits for the owner to start it", NotchState.WaitingForUser,
    NotchModel.FromTeamAgent(J("""{"state":"CREATED","team":{"role":"coordinator"},"run":null}"""), false));
var unstarted = NotchModel.Agents(J("""
{ "missions": { "missions": [ { "id": "m", "title": "T", "state": "waiting_for_approval", "teamView": { "phase": "planning" }, "requests": [] } ] },
  "agents": { "agents": [ { "id": "c", "missionId": "m", "team": { "role": "coordinator" }, "state": "CREATED" },
                          { "id": "p", "missionId": "m", "team": { "role": "planner" }, "state": "PLANNING", "current": { "kind": "plan", "state": "pending" } } ] } }
"""), Now);
Eq("an unstarted team is not shown as awaiting a plan approval", "WaitingForUser,Queued", string.Join(",", unstarted.Select(c => c.State)));
var review = NotchModel.Agents(J("""
{ "missions": { "missions": [ { "id": "m", "title": "T", "state": "waiting_for_approval", "teamView": { "phase": "review" }, "requests": [] } ] },
  "agents": { "agents": [ { "id": "c", "missionId": "m", "team": { "role": "coordinator" }, "state": "VERIFYING" } ] } }
"""), Now);
Eq("a team in plan review shows its Coordinator awaiting approval", NotchState.WaitingForApproval, review[0].State);
Eq("stopped member", NotchState.Canceled, NotchModel.FromTeamAgent(J("""{"state":"STOPPED"}"""), false));
Eq("completed member", NotchState.Completed, NotchModel.FromTeamAgent(J("""{"state":"COMPLETED","current":{"state":"running"}}"""), false));
Eq("interrupted member", NotchState.Recovering, NotchModel.FromTeamAgent(J("""{"state":"INTERRUPTED"}"""), false));

// ── Persistent tasks ───────────────────────────────────────────────────────────────────────────────
Eq("queued task", NotchState.Queued, NotchModel.FromPtask(J("""{"state":"QUEUED"}""")));
Eq("queued, model unavailable", NotchState.WaitingForTool, NotchModel.FromPtask(J("""{"state":"QUEUED","blocked":{"code":"MODEL_UNAVAILABLE"}}""")));
Eq("queued, paused by owner is not a tool wait", NotchState.Queued, NotchModel.FromPtask(J("""{"state":"QUEUED","blocked":{"code":"OWNER_PAUSED"}}""")));
Eq("running with a pending action", NotchState.WaitingForApproval, NotchModel.FromPtask(J("""{"state":"RUNNING","pendingAction":{"actionId":"a"}}""")));
Eq("awaiting approval", NotchState.WaitingForApproval, NotchModel.FromPtask(J("""{"state":"AWAITING_APPROVAL"}""")));
Eq("running", NotchState.Executing, NotchModel.FromPtask(J("""{"state":"RUNNING","activity":"Reading files"}""")));
Eq("uncertain needs the owner's check", NotchState.NeedsCheck, NotchModel.FromPtask(J("""{"state":"UNCERTAIN"}""")));
Eq("cancelled", NotchState.Canceled, NotchModel.FromPtask(J("""{"state":"CANCELLED"}""")));
Eq("failed", NotchState.Failed, NotchModel.FromPtask(J("""{"state":"FAILED"}""")));

// ── Ordering, recency, filtering ─────────────────────────────────────────────────────────────────
var snapshot = J($$"""
{
  "personalAgents": { "slots": [
    { "slot": 2, "weapon": "spear", "displayName": "Spear", "active": true, "agent": null, "presentation": { "state": "UNASSIGNED" } },
    { "slot": 1, "weapon": "gada", "displayName": "Gada", "active": true, "agent": { "id": "coord", "team": true, "missionId": "m1", "missionTitle": "Build page" },
      "presentation": { "state": "ACTIVE", "basis": { "kind": "team-step", "role": "implementer" } }, "progress": { "completed": 1, "total": 4, "verified": 1 } },
    { "slot": 3, "weapon": "chakra", "displayName": "Vishnu Chakra", "active": false, "agent": null, "presentation": { "state": "IDLE" } }
  ] },
  "missions": { "missions": [
    { "id": "m1", "title": "Build page", "state": "running", "createdAt": 10 },
    { "id": "m0", "title": "Old team", "state": "completed", "createdAt": 1, "finishedAt": {{Now - NotchModel.RecentMs - 1}} }
  ] },
  "agents": { "agents": [
    { "id": "tester", "missionId": "m1", "team": { "role": "tester" }, "state": "WAITING_FOR_DEPENDENCY", "current": { "kind": "verify_output", "state": "pending" }, "createdAt": 5 },
    { "id": "coord", "missionId": "m1", "team": { "role": "coordinator" }, "state": "RUNNING", "createdAt": 1 },
    { "id": "impl", "missionId": "m1", "team": { "role": "implementer" }, "state": "RUNNING", "current": { "kind": "generate_html", "state": "running", "provider": "ollama", "model": "qwen" }, "createdAt": 3 },
    { "id": "oldplanner", "missionId": "m0", "team": { "role": "planner" }, "state": "COMPLETED", "createdAt": 1 }
  ] },
  "persistentTasks": { "tasks": [
    { "id": "p2", "title": "Recent done", "state": "COMPLETED", "createdAt": 20, "updatedAt": {{Now - 1000}} },
    { "id": "p1", "title": "Running", "state": "RUNNING", "createdAt": 15, "progress": { "done": 1, "total": 2 }, "models": ["qwen"] },
    { "id": "p0", "title": "Old done", "state": "COMPLETED", "createdAt": 1, "updatedAt": {{Now - NotchModel.RecentMs - 1}} }
  ] },
  "tasks": [
    { "id": "c1", "title": "Hi", "state": "running", "provider": "ollama", "model": "qwen", "createdAt": 30 },
    { "id": "c0", "title": "Done", "state": "completed", "createdAt": 2 },
    { "id": "s1", "title": "Mission child", "state": "running", "mission": { "id": "m1" }, "createdAt": 31 }
  ]
}
""");
var chips = NotchModel.Agents(snapshot, Now);
Eq("chip order and filtering", "slot:1,slot:2,team:impl,team:tester,ptask:p1,ptask:p2,orch:c1", string.Join(",", chips.Select(c => c.Key)));
Eq("slotted Coordinator is not repeated as a team chip", false, chips.Any(c => c.Key == "team:coord"));
Eq("slot automation id follows its weapon", "AgentGada", chips[0].AutomationId);
Eq("slot 1 delegates", NotchState.Delegating, chips[0].State);
Eq("implementer is thinking", NotchState.Thinking, chips[2].State);
Eq("implementer identity is Gada (execution)", "gada", chips[2].Identity);
Eq("tester identity is Sword (verification)", "sword", chips[3].Identity);
Check("progress is Host step counts, never a percentage", chips[0].Detail == "1 of 4 steps, 1 Host-verified" && !chips.Any(c => (c.Detail ?? "").Contains('%')), chips[0].Detail ?? "");
Check("accessible name carries name, role, state and task",
    chips[2].AccessibleName == "Implementer · Build page team · Thinking (model generating) · generate_html (running) · ollama · qwen", chips[2].AccessibleName);
Check("stable order across repeated snapshots", string.Join(",", NotchModel.Agents(snapshot, Now).Select(c => c.Key)) == string.Join(",", chips.Select(c => c.Key)));
Eq("empty snapshot gives no chips", 0, NotchModel.Agents(J("{}"), Now).Count);

// ── Overflow drops the least important chips first and keeps the shown ones in stable order ─────
NotchAgent Chip(string key, NotchState s, long at) => new(key, key, key, "", "task", s, null, null, null, null, at);
var many = new List<NotchAgent>
{
    Chip("slot1", NotchState.Idle, 0), Chip("slot2", NotchState.Idle, 0), Chip("oldDone", NotchState.Completed, 100), Chip("working", NotchState.Executing, 50),
    Chip("newDone", NotchState.Completed, 900), Chip("approval", NotchState.WaitingForApproval, 10), Chip("queued", NotchState.Queued, 20), Chip("failed", NotchState.Failed, 30),
};
Eq("overflow keeps attention, work, failure, waiting, newest finished; in original order", "working,newDone,approval,queued,failed",
    string.Join(",", NotchModel.Visible(many, 5).Select(c => c.Key)));
Eq("no overflow keeps everything", 8, NotchModel.Visible(many, 8).Count);

// ── Labels and glyphs: every non-idle state is readable without colour or motion ─────────────────
foreach (var s in Enum.GetValues<NotchState>())
{
    Check($"label {s}", NotchModel.Label(s).Length > 0);
    if (s != NotchState.Idle) Check($"glyph {s}", NotchModel.Glyph(s).Length > 0);
}
Check("only work in progress animates", Enum.GetValues<NotchState>().Where(NotchModel.IsActive).SequenceEqual(new[] { NotchState.Thinking, NotchState.Planning, NotchState.Executing, NotchState.Delegating }));

// ── MA5-S2 Phase 3: the voice pill claims only what the Host voice snapshot reports ──────────────
string V(string voice) => NotchVoice.From(J(voice), Now).State;
Eq("no voice section is off", "OFF", NotchVoice.From(default, Now).State);
Eq("closed session is off", "OFF", V("""{"open":false,"state":"IDLE","capturing":true}"""));
Eq("open idle", "ON", V("""{"open":true,"state":"IDLE"}"""));
Eq("arming", "ARMING", V("""{"open":true,"state":"ARMING"}"""));
Eq("duplex starting", "ARMING", V("""{"open":true,"state":"IDLE","duplex":{"starting":true}}"""));
Eq("listening without confirmed capture is not listening", "ARMING", V("""{"open":true,"state":"LISTENING","capturing":false}"""));
Eq("listening", "LISTENING", V("""{"open":true,"state":"LISTENING","capturing":true}"""));
Eq("recognizing from a partial", "RECOGNIZING", V("""{"open":true,"state":"LISTENING","capturing":true,"partial":"what are"}"""));
Eq("transcribing", "RECOGNIZING", V("""{"open":true,"state":"TRANSCRIBING"}"""));
Eq("thinking", "THINKING", V("""{"open":true,"state":"PROCESSING"}"""));
Eq("speaking needs confirmed playback", "THINKING", V("""{"open":true,"state":"SPEAKING","playing":false}"""));
Eq("speaking", "SPEAKING", V("""{"open":true,"state":"SPEAKING","playing":true}"""));
Eq("held reply is the user interrupting", "INTERRUPTING", V("""{"open":true,"state":"SPEAKING","playing":true,"outputHeld":true}"""));
Eq("interrupted", "INTERRUPTED", V("""{"open":true,"state":"INTERRUPTED"}"""));
Eq("muted state", "MUTED", V("""{"open":true,"state":"MUTED","muted":true}"""));
Eq("muted flag while idle", "MUTED", V("""{"open":true,"state":"IDLE","muted":true}"""));
Eq("device unavailable", "DEVICE_UNAVAILABLE", V("""{"open":true,"state":"DEVICE_UNAVAILABLE"}"""));
Eq("error", "ERROR", V("""{"open":true,"state":"ERROR"}"""));
Eq("disconnected is its own state", "DISCONNECTED", NotchVoice.Disconnected.State);
Eq("full duplex speaking says it also listens", "Speaking · listening", NotchVoice.From(J("""{"open":true,"state":"SPEAKING","playing":true,"capturing":true}"""), Now).Label);
// Level: only a fresh, measured reading while capture is confirmed. -60 dBFS..0 dBFS maps to 0..1.
Check("fresh level is -30 dBFS at half scale", Math.Abs((NotchVoice.From(J($$$"""{"open":true,"state":"LISTENING","capturing":true,"level":{"rms":0.0316227766,"peak":0.01,"speech":false,"at":{{{Now - 100}}} }}"""), Now).Level ?? -1) - 0.5) < 1e-6);
Eq("stale level hidden", null, NotchVoice.From(J($$$"""{"open":true,"state":"LISTENING","capturing":true,"level":{"rms":0.1,"at":{{{Now - 5_000}}} }}"""), Now).Level);
Eq("no capture, no level", null, NotchVoice.From(J($$$"""{"open":true,"state":"PROCESSING","capturing":false,"level":{"rms":0.1,"at":{{{Now}}} }}"""), Now).Level);
Eq("muted, no level", null, NotchVoice.From(J($$$"""{"open":true,"state":"LISTENING","capturing":true,"muted":true,"level":{"rms":0.1,"at":{{{Now}}} }}"""), Now).Level);
Eq("silence is zero", 0.0, NotchVoice.LevelOf(J($$$"""{"rms":0,"at":{{{Now}}} }"""), Now));
Eq("full scale clamps", 1.0, NotchVoice.LevelOf(J($$$"""{"rms":2,"at":{{{Now}}} }"""), Now));
foreach (var s in new[] { "OFF", "ON", "ARMING", "LISTENING", "RECOGNIZING", "THINKING", "SPEAKING", "INTERRUPTING", "INTERRUPTED", "MUTED", "DEVICE_UNAVAILABLE", "ERROR" })
    Check($"announcement {s}", NotchVoice.Announcement(new VoiceView(s, "x", "", "idle", null, null)).StartsWith("Voice: "));

// ── E2b: the Host's validated notch theme tokens — the same rules the island enforces (Bunny-Island.Theme.ps1) ──
const string Palette = "\"light\":{\"fill\":\"#101018\",\"fillEnd\":\"#1a1a24\",\"stroke\":\"#f8f8f0\",\"ink\":\"#f8f8f0\",\"muted\":\"#c8c8e0\",\"accent\":\"#f8d030\",\"accentInk\":\"#181820\",\"glow\":\"#fcee0a\"},\"dark\":{\"fill\":\"#22307a\",\"fillEnd\":\"#2b3a8c\",\"stroke\":\"#f8f8f0\",\"ink\":\"#f8f8f0\",\"muted\":\"#c8c8e0\",\"accent\":\"#f8d030\",\"accentInk\":\"#181820\",\"glow\":\"#e05080\"}";
JsonElement TokenView(string extra = "", string variant = "dark", long revision = 7, string schema = "bunny-a.ui-theme.v1") => J(
    "{\"revision\":" + revision + ",\"uiTheme\":{\"notch\":{\"schema\":\"" + schema + "\",\"theme\":\"pixel\",\"name\":\"Pixel Art\",\"shape\":\"frame\",\"radius\":6,\"border\":2,\"glow\":true,\"font\":\"Lucida Console\",\"highContrast\":false,\"variant\":\"" + variant + "\"," + Palette + (extra.Length == 0 ? "" : "," + extra) + "}}}");
var tokens = NotchTokens.From(TokenView());
Check("E2b valid tokens parse", tokens is not null);
Eq("E2b theme id", "pixel", tokens!.Theme);
Eq("E2b shape", "frame", tokens.Shape);
Eq("E2b font", "Lucida Console", tokens.Font);
Eq("E2b radius", 6, tokens.Radius);
Eq("E2b border", 2, tokens.Border);
Eq("E2b revision", 7, tokens.Revision);
Eq("E2b dark fill upper-cased", "#22307A", tokens.Color(false, "fill"));
Eq("E2b light ink", "#F8F8F0", tokens.Color(true, "ink"));
Eq("E2b no glass block parses to none", null, tokens.Glass);
Check("E2b the restyle key is stable", tokens.Key == tokens.Key);
Eq("E2b a saved dark variant wins over both preferences", false, tokens.Light("Light", true));
var systemView = NotchTokens.From(TokenView(variant: "system"));
Check("E2b a system variant parses", systemView is not null);
Eq("E2b system defers to the notch's own light choice", true, systemView!.Light("Light", false));
Eq("E2b system keeps the notch's own dark choice", false, systemView.Light("Dark", false));
Eq("E2b system otherwise follows Windows", false, systemView.Light("System", false));
Eq("E2b system follows Windows when it says light", true, systemView.Light("System", true));
var unsavedView = NotchTokens.From(TokenView(revision: 0));
Eq("E2b revision 0 keeps the notch's own dark choice", false, unsavedView!.Light("Dark", true));
Eq("E2b revision 0 keeps the notch's own light choice", true, unsavedView.Light("Light", false));
foreach (var (name, broken) in new[] {
    ("foreign schema", TokenView(schema: "bunny-a.ui-theme.v9")),
    ("unknown shape", J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"star","radius":6,"border":2,"glow":true,"font":"Consolas","highContrast":false,"variant":"dark","light":{},"dark":{}}}}""")),
    ("unknown font", J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"plate","radius":6,"border":2,"glow":true,"font":"Comic Sans MS","highContrast":false,"variant":"dark","light":{},"dark":{}}}}""")),
    ("injected font", J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"plate","radius":6,"border":2,"glow":true,"font":"$(calc.exe)","highContrast":false,"variant":"dark","light":{},"dark":{}}}}""")),
})
    Check($"E2b hostile: {name} falls back", NotchTokens.From(broken) is null, $"{name} must keep the local theme");
var hostileRadiusView = J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"plate","radius":99,"border":2,"glow":true,"font":"Consolas","highContrast":false,"variant":"dark","light":{},"dark":{}}}}""");
Check("E2b hostile: radius 99 falls back", NotchTokens.From(hostileRadiusView) is null);
var borderView = J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"plate","radius":6,"border":-1,"glow":true,"font":"Consolas","highContrast":false,"variant":"dark","light":{},"dark":{}}}}""");
Check("E2b hostile: border -1 falls back", NotchTokens.From(borderView) is null);
Check("E2b absent uiTheme falls back", NotchTokens.From(J("""{"hostIdentity":{"hostId":"x","epoch":"y"}}""")) is null);
// The E1 glass block rides additively; malformed decoration drops only the block, never the theme.
var glassView = NotchTokens.From(TokenView(extra: "\"glass\":{\"intensity\":85,\"rimAlpha\":0.895,\"sheenAlpha\":0.707}"));
Eq("E2b glass intensity", 85, glassView!.Glass!.Intensity);
Eq("E2b glass rim", 0.895, glassView.Glass.RimAlpha);
Eq("E2b glass sheen", 0.707, glassView.Glass.SheenAlpha);
Check("E2b the glass values change the restyle key", glassView.Key != tokens.Key);
var badGlass = NotchTokens.From(TokenView(extra: "\"glass\":{\"intensity\":101,\"rimAlpha\":0.5,\"sheenAlpha\":0.5}"));
Check("E2b a malformed glass block keeps the theme", badGlass is not null);
Eq("E2b the malformed block is dropped", null, badGlass!.Glass);
Check("E2b the malformed block keeps the plain key", badGlass.Key == tokens.Key);
var badHex = NotchTokens.From(J(TokenView().GetRawText().Replace("#fcee0a", "#12345g")));
Check("E2b a bad hex color falls back", badHex is null);
var missingPalette = NotchTokens.From(J("""{"revision":7,"uiTheme":{"notch":{"schema":"bunny-a.ui-theme.v1","theme":"pixel","name":"x","shape":"plate","radius":6,"border":2,"glow":true,"font":"Consolas","highContrast":false,"variant":"dark","dark":{"fill":"#000000","fillEnd":"#000000","stroke":"#000000","ink":"#000000","muted":"#000000","accent":"#000000","accentInk":"#000000","glow":"#000000"}}}}"""));
Check("E2b a missing light palette falls back", missingPalette is null);

// ── E2b art slice: canonical character-art mapping + per-slot skins (the PS island's semantics) ──
Eq("art: gada compact is the chip art", "gada.compact", CharacterArt.WeaponArtId("gada", "ACTIVE", "compact"));
Eq("art: researching is the second pose", "gada.pose2", CharacterArt.WeaponArtId("gada", "RESEARCHING", "pose"));
Eq("art: file work codes", "gada.pose3", CharacterArt.WeaponArtId("gada", "FILE_WORK", "pose"));
Eq("art: spear verifying tests", "spear.pose4", CharacterArt.WeaponArtId("spear", "VERIFYING", "pose"));
Eq("art: gada completes on the fifth pose", "gada.pose5", CharacterArt.WeaponArtId("gada", "COMPLETED", "pose"));
Eq("art: spear completes on the fifth pose", "spear.pose5", CharacterArt.WeaponArtId("spear", "VERIFIED", "pose"));
Eq("art: chakra has no fifth pose", "chakra.hero", CharacterArt.WeaponArtId("chakra", "COMPLETED", "pose"));
Eq("art: sword verifies on its hero", "sword.hero", CharacterArt.WeaponArtId("sword", "VERIFIED", "pose"));
Eq("art: hero size is the identity well", "gada.hero", CharacterArt.WeaponArtId("gada", "IDLE", "hero"));
Eq("art: failed stays idle so no pose claims a result", "gada.pose1", CharacterArt.WeaponArtId("gada", "FAILED", "pose"));
Eq("art: waiting stays idle", "spear.pose1", CharacterArt.WeaponArtId("spear", "WAITING_FOR_USER", "pose"));
Check("art: a task chip is never a character", CharacterArt.WeaponArtId("task", "RUNNING", "compact") is null && CharacterArt.WeaponArtId("task", "CODING", "pose") is null);
Check("art: a provider is never drawn as a character", CharacterArt.WeaponArtId("codex", "CODING", "pose") is null);
foreach (var state in new[] { "UNASSIGNED", "IDLE", "PLANNING", "ACTIVE", "WAITING", "PAUSED", "STOPPED", "RECOVERING", "UNKNOWN", "OFFLINE", "SOMETHING_NEW" })
    Eq($"art: {state} keeps the idle tile", "gada.pose1", CharacterArt.WeaponArtId("gada", state, "pose"));
Eq("skins: gada's signature is glossy", "glossy", CharacterArt.Signature("gada"));
Eq("skins: spear's signature is cel", "cel", CharacterArt.Signature("spear"));
Eq("skins: chakra's signature is arcade", "arcade", CharacterArt.Signature("chakra"));
Eq("skins: sword's signature is comic", "comic", CharacterArt.Signature("sword"));
Eq("skins: an unknown weapon still renders plain", "glossy", CharacterArt.Signature("other"));
Eq("skins: glossy glows", ("#FFD27A", 8.0, 0.0, 0.55), CharacterArt.StyleEffect("glossy").GetValueOrDefault());
Eq("skins: cel outlines dark", ("#05060A", 0.0, 1.2, 1.0), CharacterArt.StyleEffect("cel").GetValueOrDefault());
Eq("skins: arcade glows cyan", ("#2EF2FF", 10.0, 0.0, 0.8), CharacterArt.StyleEffect("arcade").GetValueOrDefault());
Eq("skins: comic inks", ("#000000", 2.5, 0.0, 1.0), CharacterArt.StyleEffect("comic").GetValueOrDefault());
Check("skins: pixel renders nearest-neighbour instead of with an effect", CharacterArt.StyleEffect("pixel") is null);
Check("skins: no host style means no effect beyond the chip's own", CharacterArt.StyleEffect(null) is null);
var noAnimate = new SlotAppearance("pixel", "off", false);
Check("skins: intensity off holds the character still", !noAnimate.Animate);
var subtle = new SlotAppearance(null, "subtle", true);
Eq("skins: subtle halves the amplitude", 0.5, subtle.Amplitude);
Eq("skins: subtle lengthens the period", 1.6, subtle.PeriodScale);
var appearanceView = CharacterArt.Appearances(J("""{"characterAppearance":{"schema":"bunny-a.character-appearance.v1","slots":[{"slot":1,"appearance":{"style":"pixel","intensity":"subtle","highContrast":true}},{"slot":3,"appearance":{"style":"glossy","intensity":"off"}}]}}"""));
Eq("skins: the view parses per slot", 2, appearanceView.Count);
Eq("skins: slot 1 pixel subtle contrast", ("pixel", "subtle", true), (appearanceView[1].Style, appearanceView[1].Intensity, appearanceView[1].HighContrast));
Eq("skins: slot 3 glossy off", ("glossy", "off", false), (appearanceView[3].Style, appearanceView[3].Intensity, appearanceView[3].HighContrast));
var laxView = CharacterArt.Appearances(J("""{"characterAppearance":{"schema":"bunny-a.character-appearance.v1","slots":[{"slot":2,"appearance":{"style":"hologram","intensity":"extra"}},{"slot":0,"appearance":{"style":"pixel"}},{"slot":9,"appearance":{"style":"cel"}},{"slot":4,"appearance":{"style":"cel","bogus":7}}]}}"""));
Eq("skins: an unknown style keeps the signature", null, laxView[2].Style);
Eq("skins: an unknown intensity reads as full", "full", laxView[2].Intensity);
Check("skins: slots outside 1-4 are refused", !laxView.ContainsKey(0) && !laxView.ContainsKey(9));
Eq("skins: a row's extra fields are ignored", "cel", laxView[4].Style);
Check("skins: no appearance block is empty and silent", CharacterArt.Appearances(J("""{"hostIdentity":{"hostId":"x","epoch":"y"}}""")).Count == 0);
Check("skins: a damaged block is empty and silent", CharacterArt.Appearances(J("""{"characterAppearance":[1,2]}""")).Count == 0);
var brokenRow = CharacterArt.Appearances(J("""{"characterAppearance":{"schema":"bunny-a.character-appearance.v1","slots":[{"slot":1},{"slot":2,"appearance":{"style":"comic"}},{"slot":"3","appearance":{"style":"comic"}},[1,2,3]]}}"""));
Check("skins: a damaged row only drops itself", brokenRow.Count == 1 && brokenRow[2].Style == "comic");

// Cross-monitor mixed-DPI notch placement (150% primary right of 100% secondary with negative coordinates).
var primaryWork = new NotchWorkArea(0, 0, 3200, 1928);
var secondaryWork = new NotchWorkArea(-1280, -164, 0, 812);
var snapToPrimary = NotchPlacement.SnapFromDrop(180, 40, primaryWork);
Eq("placement: drop near top of primary stays on primary Top", "Top", snapToPrimary.Edge);
Check("placement: primary drop ratio is in (0, 0.2)", snapToPrimary.Ratio > 0.0 && snapToPrimary.Ratio < 0.2);
var posOnPrimary = NotchPlacement.PositionOnEdge(primaryWork, snapToPrimary.Edge, snapToPrimary.Ratio, 900, 96);
Check("placement: primary position stays strictly inside primary work area (never straddles negative seam)", posOnPrimary.X >= primaryWork.Left && posOnPrimary.X + 900 <= primaryWork.Right && posOnPrimary.Y == primaryWork.Top);

var snapToSecondary = NotchPlacement.SnapFromDrop(-640, -140, secondaryWork);
Eq("placement: drop near top of secondary snaps to Top", "Top", snapToSecondary.Edge);
Eq("placement: drop at horizontal center of secondary gives ratio 0.5", 0.5, snapToSecondary.Ratio);
var posOnSecondary = NotchPlacement.PositionOnEdge(secondaryWork, "Top", 0.5, 600, 72);
Eq("placement: secondary centered top position", (-940, -164), posOnSecondary);

var snapRightSecondary = NotchPlacement.SnapFromDrop(-30, 320, secondaryWork);
Eq("placement: drop near right edge of secondary snaps to Right", "Right", snapRightSecondary.Edge);
var posRightSecondary = NotchPlacement.PositionOnEdge(secondaryWork, "Right", snapRightSecondary.Ratio, 88, 360);
Check("placement: right-docked secondary stays flush inside secondary work area", posRightSecondary.X == secondaryWork.Right - 88 && posRightSecondary.Y >= secondaryWork.Top && posRightSecondary.Y + 360 <= secondaryWork.Bottom);

var oversizedPos = NotchPlacement.PositionOnEdge(secondaryWork, "Bottom", 1.0, 2000, 1200);
Eq("placement: oversized window clamps to target monitor origin instead of spilling across seam", (secondaryWork.Left, secondaryWork.Top), oversizedPos);

// APEX UIX-04: fullscreen yield.
var mon = new PxRect(0, 0, 2560, 1600);
Check("fullscreen: shell-confirmed app covering the notch's monitor yields", NotchFullscreen.ShouldYield(new PxRect(0, 0, 2560, 1600), "Chrome_WidgetWin_1", false, mon, NotchFullscreen.QUNS_BUSY));
Check("fullscreen: exclusive D3D yields whatever the geometry", NotchFullscreen.ShouldYield(new PxRect(0, 0, 10, 10), "Game", false, mon, NotchFullscreen.QUNS_RUNNING_D3D_FULL_SCREEN));
Check("fullscreen: presentation mode yields", NotchFullscreen.ShouldYield(new PxRect(0, 0, 10, 10), "x", false, mon, NotchFullscreen.QUNS_PRESENTATION_MODE));
Check("fullscreen: a covering window the shell does not call fullscreen keeps the notch", !NotchFullscreen.ShouldYield(new PxRect(-8, -8, 2568, 1608), "Notepad", false, mon, 5));
Check("fullscreen: fullscreen on another monitor keeps the notch", !NotchFullscreen.ShouldYield(new PxRect(2560, 0, 4480, 1080), "Video", false, mon, NotchFullscreen.QUNS_BUSY));
Check("fullscreen: the desktop never counts", !NotchFullscreen.ShouldYield(new PxRect(0, 0, 2560, 1600), "Progman", false, mon, NotchFullscreen.QUNS_BUSY));
Check("fullscreen: the notch itself never counts", !NotchFullscreen.ShouldYield(new PxRect(0, 0, 2560, 1600), "HwndWrapper", true, mon, NotchFullscreen.QUNS_BUSY));
Check("fullscreen: a partial window keeps the notch", !NotchFullscreen.ShouldYield(new PxRect(0, 0, 2560, 1500), "App", false, mon, NotchFullscreen.QUNS_BUSY));

// UI Studio (Windows read-and-export tab): the uiStudio section of /state, never a guess.
var studio = UiStudioView.Parse(J("""
{ "uiStudio": { "designs": [
  { "id": "d1", "title": "Bakery landing", "versions": [
    { "id": "v1", "n": 1, "state": "ready", "instruction": "a bakery landing page", "kind": "generate" },
    { "id": "v2", "n": 2, "state": "generating", "instruction": "Polish: phone", "kind": "polish", "stage": "critique" },
    { "id": "v3", "n": 3, "state": "exploded", "instruction": "x" } ] },
  { "id": "d2", "title": "Pricing", "versions": [ { "id": "w1", "n": 1, "state": "rejected", "instruction": "pricing" } ] },
  { "title": "no id is skipped", "versions": [] } ] } }
"""));
Eq("ui studio: two designs with ids", "d1,d2", string.Join(",", studio.Select(d => d.Id)));
Eq("ui studio: versions keep the Host order", "1,2,3", string.Join(",", studio[0].Versions.Select(v => v.N)));
Eq("ui studio: known states read as labels", "Ready,Generating", string.Join(",", studio[0].Versions.Take(2).Select(v => v.State)));
Eq("ui studio: an unknown state reads as Unknown", "Unknown", studio[0].Versions[2].State);
Eq("ui studio: rejected", "Rejected", studio[1].Versions[0].State);
Eq("ui studio: instruction kept", "Polish: phone", studio[0].Versions[1].Instruction);
Check("ui studio: only a ready version can be exported", studio[0].Versions[0].CanExport && !studio[0].Versions[1].CanExport && !studio[1].Versions[0].CanExport);
Eq("ui studio: a damaged section yields no designs", 0, UiStudioView.Parse(J("""{ "uiStudio": { "designs": "oops" } }""")).Count);
Eq("ui studio: a missing section yields no designs", 0, UiStudioView.Parse(J("""{ }""")).Count);
Eq("ui studio: html from ui.version.get", "<html>ok</html>", UiStudioView.HtmlFrom(J("""{ "ok": true, "data": { "version": { "id": "v1", "html": "<html>ok</html>" } } }""")));
Eq("ui studio: no html when the reply has none", null, UiStudioView.HtmlFrom(J("""{ "ok": true, "data": { "version": { "id": "v1", "html": null } } }""")));
Eq("ui studio: download name matches the web", "bakery-landing-v3.html", UiStudioView.DownloadName("Bakery  Landing!", 3));
Eq("ui studio: download name falls back", "design-v1.html", UiStudioView.DownloadName("***", 1));
Eq("ui studio: long instructions are shortened in the list", 60, (studio[0].Versions[0] with { Instruction = new string('x', 300) }).ShortInstruction.Length);

// Review fixes: the selection survives a refresh; the newest ready version is picked by default; rows are one line.
var picks = new List<UiVersionRow> { new("a", 1, "Ready", "x"), new("b", 2, "Ready", "y"), new("c", 3, "Generating", "z") };
Eq("ui studio: the owner's selection is kept", "a", UiStudioView.PickVersion(picks, "a")?.Id);
Eq("ui studio: a vanished selection falls back to the newest ready version", "b", UiStudioView.PickVersion(picks, "gone")?.Id);
Eq("ui studio: no selection picks the newest ready version", "b", UiStudioView.PickVersion(picks, null)?.Id);
Eq("ui studio: nothing ready picks the newest version", "z2", UiStudioView.PickVersion([new("z1", 1, "Failed", ""), new("z2", 2, "Generating", "")], null)?.Id);
Eq("ui studio: no versions picks nothing", null, UiStudioView.PickVersion([], null)?.Id);
Eq("ui studio: list rows are one line", "line one line two", new UiVersionRow("r", 1, "Ready", "line one\n  line two").ShortInstruction);
// FreeMesh (Models screen, read-only): the freeMesh section of /state; UNKNOWN is never a number.
var mesh = J("""
{ "freeMesh": { "localFallback": "ready", "totals": { "requestsToday": 4 }, "endpoints": [
  { "model": "groq/openai/gpt-oss-120b", "zeroCost": "VERIFIED_FREE", "reason": null, "quota": { "headroom": 0.5, "requestsToday": 3, "dailyLimit": 1000, "dailyLimitSource": "published" } },
  { "model": "google/gemini-3.8-flash", "zeroCost": "BLOCKED", "reason": "not confirmed", "quota": { "headroom": null, "requestsToday": 0, "dailyLimit": 100, "dailyLimitSource": "bunny_ceiling" } },
  { "model": "local/llama/q.gguf", "zeroCost": "LOCAL", "reason": null, "quota": {} },
  { "zeroCost": "LOCAL" } ] } }
""");
var meshRows = FreeMeshView.Rows(mesh);
Eq("freemesh: rows with a model only", 3, meshRows.Count);
Eq("freemesh: verified row", "groq/openai/gpt-oss-120b · Verified free · 3 today · 1000/day · 50% headroom", meshRows[0].ToString());
Eq("freemesh: blocked row keeps its reason and UNKNOWN headroom", "google/gemini-3.8-flash · Not eligible — not confirmed · 0 today · 100/day (Bunny ceiling) · headroom UNKNOWN", meshRows[1].ToString());
Eq("freemesh: local row", "Local · this PC", meshRows[2].Status);
Eq("freemesh: summary", "FreeMesh · AUTO_FREE on · 2 of 3 usable at zero cost · local fallback ready · today 4 requests, $0.00", FreeMeshView.Summary(mesh, "auto_free"));
Eq("freemesh: an older Host has no summary", null, FreeMeshView.Summary(J("""{ }"""), "balanced"));
Eq("freemesh: a damaged section yields no rows", 0, FreeMeshView.Rows(J("""{ "freeMesh": { "endpoints": "oops" } }""")).Count);

// Security round: the same decisions as the web page. Fixes are applied only after they were shown.
var security = J("""
{ "projects": [ { "id": "p1", "name": "Shop" }, { "id": "p2", "name": "Old", "lifecycle": "ARCHIVED" }, { "name": "no id" } ],
  "security": { "runs": [
  { "id": "r2", "projectName": "Shop", "status": "completed", "by": null, "activity": "Finished", "activeMs": 185000, "decision": null, "reason": null,
    "changed": ["server.js"], "refused": [], "notes": ["2 files were left out."], "findings": [
      { "by": "spear", "file": "server.js", "line": 12, "what": "Text from the address is put into the page", "harm": "Others can run code", "proof": "browser", "state": "fixed", "note": null },
      { "by": "chakra", "file": "a.js", "line": 3, "what": "A guess", "harm": "Unknown", "proof": "none", "state": "unproven", "note": "Could not be shown" } ] },
  { "id": "r1", "projectName": "Shop", "status": "running", "by": "sword", "activity": "Looking", "changed": [], "notes": [], "findings": [] } ] } }
""");
var rounds = SecurityView.Runs(security);
Eq("security: rounds are listed", "Shop · Completed|Shop · Running", string.Join("|", SecurityView.RunRows(rounds)));
Eq("security: archived projects are not offered", "p1", string.Join(",", SecurityView.Projects(security).Select(p => p.Id)));
Eq("security: a damaged section lists nothing", 0, SecurityView.Runs(J("""{ "security": { "runs": "oops" } }""")).Count);
Eq("security: the chosen round stays", "r1", SecurityView.Shown(rounds, "r1")?.Json("id"));
Eq("security: a vanished round falls back to the newest", "r2", SecurityView.Shown(rounds, "gone")?.Json("id"));
Check("security: no rounds shows none", SecurityView.Shown([], null) == null);
Eq("security: headline", "Shop · Completed · 3 min of work", SecurityView.Headline(rounds[0]));
var unseen = SecurityView.Decide(rounds[0], false, []);
Check("security: fixes cannot be applied before they were shown", unseen is { Show: true, Keep: true, Apply: false, LeaveOut: false, Undo: false, Stop: false });
Eq("security: nothing was changed yet", "Your project has not been changed.", unseen.Text);
Check("security: fixes can be applied after they were shown", SecurityView.Decide(rounds[0], true, []) is { Apply: true, LeaveOut: false });
var held = SecurityView.Decide(rounds[0], true, ["server.js: You changed it."]);
Check("security: a conflict offers only the other fixes", held is { Apply: false, LeaveOut: true });
Eq("security: a conflict says nothing was written", "Nothing was written yet. 1 file would stay as it is:", held.Text);
Check("security: the reason stands in the report", SecurityView.Report(rounds[0], held, ["server.js: You changed it."]).EndsWith("server.js: You changed it."));
Check("security: a running round can be stopped, not applied", SecurityView.Decide(rounds[1], true, []) is { Stop: true, Continue: false, Show: false, Apply: false, Keep: false });
Check("security: the agent at work is marked", SecurityView.Report(rounds[1], SecurityView.Decide(rounds[1], false, []), []).Contains("Sword (Access) · At work"));
var report = SecurityView.Report(rounds[0], unseen, []);
Check("security: findings are grouped with their proof", report.Contains("Fixed (1)") && report.Contains("server.js, line 12 · Shown in the browser · Spear") && report.Contains("Not proven (1)") && report.Contains("Could not be shown"), report);
Check("security: notes are shown", report.Contains("2 files were left out."), report);
var applied = J("""{ "status": "completed", "decision": "applied", "changed": ["a"] }""");
Check("security: applied fixes can only be undone", SecurityView.Decide(applied, true, []) is { Undo: true, Apply: false, Show: false, Keep: false });
var undone = J("""{ "status": "completed", "decision": "undone", "changed": ["a"], "refused": [ { "file": "a", "why": "You changed it." } ] }""");
Check("security: an incomplete undo names its files", SecurityView.Report(undone, SecurityView.Decide(undone, false, []), []).Contains("a: You changed it."));
var shownChanges = SecurityView.ChangesFrom(J("""{ "ok": true, "data": { "changes": [ { "file": "a.js", "lines": [ { "kind": "-", "text": "old" }, { "kind": "+", "text": "new" } ] }, { "file": "b.js", "lines": [ { "kind": " ", "text": "same" } ] } ] } }"""));
Check("security: every changed line of every file is shown", shownChanges is { } all && all.Contains("- old") && all.Contains("+ new") && all.Contains("── b.js") && all.Contains("same"), shownChanges ?? "none");
Eq("security: a reply without changes shows nothing", null, SecurityView.ChangesFrom(J("""{ "ok": true, "data": { "changes": [] } }""")));
Eq("security: refused files with nothing written are conflicts", "a: x", string.Join("|", SecurityView.ConflictsFrom(J("""{ "data": { "written": [], "refused": [ { "file": "a", "why": "x" } ] } }"""))));
Eq("security: once something was written there is no conflict", 0, SecurityView.ConflictsFrom(J("""{ "data": { "written": ["b"], "refused": [ { "file": "a", "why": "x" } ] } }""")).Count);
Console.WriteLine(failures == 0 ? "ALL PASSED" : $"{failures} FAILED");
return failures;
