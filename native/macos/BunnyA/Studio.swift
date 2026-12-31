import AppKit
import SwiftUI

/// The studio: a goal becomes a plan for Lead, Game, Software and Quality. The plan waits under Approvals like every Mission.
/// The skills are the texts the agents work by; the owner can read and change them here.
struct StudioScreen: View {
    @ObservedObject var store: AppStore

    private static let agents: [(name: String, icon: String, does: String)] = [
        ("Lead", "flag.fill", "Writes the brief"), ("Game", "gamecontroller.fill", "Designs and builds games"),
        ("Software", "hammer.fill", "Designs, builds and repairs"), ("Quality", "checkmark.seal.fill", "Checks, and changes nothing"),
    ]
    private var goal: String { store.studioGoal.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                launcher
                ForEach(Array(store.studioMissions.prefix(6).enumerated()), id: \.offset) { _, mission in work(mission) }
                skills
            }
            .padding(20)
        }
        .task(id: store.connected) { await store.loadStudioSkills() }
    }

    // MARK: A new plan

    private var launcher: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 10) {
                Text("What should the studio make?").font(.system(size: 14.5, weight: .bold)).foregroundColor(BunnyPalette.text)
                HStack(spacing: 8) { ForEach(Self.agents, id: \.name) { agent in member(agent.name, agent.icon, agent.does) } }
                HStack(spacing: 8) {
                    TextField("For example: a small browser game where a rabbit collects carrots", text: $store.studioGoal)
                        .glassInputWell()
                        .onSubmit { if ready { Task { await store.planStudio() } } }
                    Picker("Kind", selection: $store.studioKind) {
                        Text("Decide by the goal").tag("")
                        Text("Game").tag("game")
                        Text("Software").tag("software")
                    }
                    .labelsHidden().frame(width: 150)
                    Picker("Project", selection: $store.studioProjectId) {
                        Text("Choose a project").tag("")
                        ForEach(Array(store.projects.enumerated()), id: \.offset) { _, project in
                            Text(jsonStr(project, "name", default: jsonStr(project, "id"))).tag(jsonStr(project, "id"))
                        }
                    }
                    .labelsHidden().frame(width: 155)
                    Button(store.studioBusy ? "Planning…" : "Make a plan") { Task { await store.planStudio() } }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .disabled(!ready)
                }
                HStack(spacing: 8) {
                    Text("Check").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                    TextField("How the tests are started. Empty: npm test", text: $store.studioCheck)
                        .glassInputWell(verticalPadding: 5.5).frame(maxWidth: 420)
                        .accessibilityLabel("Check that Bunny runs after building and repairing")
                    Spacer()
                }
                Text(store.projects.isEmpty ? "There is no project yet. Add a folder under Projects first." : "Nothing runs before you approve the plan.")
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                if let problem = store.studioProblem { warning(problem) }
            }
        }
    }
    private var ready: Bool { store.connected && !store.studioBusy && !goal.isEmpty && !store.studioProjectId.isEmpty }

    private func member(_ name: String, _ icon: String, _ does: String) -> some View {
        HStack(spacing: 7) {
            Image(systemName: icon).foregroundColor(BunnyPalette.glow).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(name).font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
                Text(does).font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted).lineLimit(1)
            }
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 7).fill(BunnyPalette.elevated.opacity(0.6)))
        .accessibilityElement(children: .combine)
    }
    private func warning(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.triangle.fill").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.warning)
            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }

    // MARK: Its work

    @ViewBuilder private func work(_ mission: [String: Any]) -> some View {
        let id = jsonStr(mission, "id"), studio = jsonDict(mission, "studio") ?? [:], verdict = jsonStr(studio, "verdict"), report = store.studioReport
        VStack(alignment: .leading, spacing: 6) {
            InlineMissionCard(missionId: id, store: store)
            HStack(spacing: 6) {
                ForEach(Array(jsonArray(mission, "steps").enumerated()), id: \.offset) { _, step in chip(step) }
                Spacer()
                if !verdict.isEmpty {
                    let (words, color) = Self.verdict(verdict)
                    Text(words).font(.system(size: 12, weight: .bold)).foregroundColor(color)
                }
                if ["working", "held"].contains(jsonStr(jsonDict(mission, "copy") ?? [:], "state")) || jsonArray(mission, "steps").contains(where: { jsonStr($0, "role") == "Quality" && jsonStr($0, "state") == "completed" }) {
                    Button(report?.id == id ? "Close" : "Reports and work") { Task { await store.openStudioReport(report?.id == id ? nil : id) } }
                        .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
                }
            }
            if let failed = jsonArray(mission, "steps").last(where: { jsonStr($0, "state") == "failed" }), let failure = jsonDict(failed, "failure"), jsonStr(failure, "category") == "verification_failed" {
                Text(jsonStr(failure, "detail").prefix(1500)).font(.system(size: 11, design: .monospaced)).foregroundColor(BunnyPalette.muted).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
            if jsonBool(studio, "sameAi") { Text("The same AI built and checked this, because no other one was free.").font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
            if let report, report.id == id {
                if let problem = report.problem { warning(problem) } else if report.texts.isEmpty { Text("There is no report yet.").font(.system(size: 12)).foregroundColor(BunnyPalette.muted) }
                if !report.work.isEmpty { Button("Show the work so far in Finder") { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: report.work) }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small) }
                ForEach(Array(report.texts.enumerated()), id: \.offset) { index, text in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(report.titles.indices.contains(index) ? report.titles[index] : "Report").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
                        Text(text).font(.system(size: 12)).foregroundColor(BunnyPalette.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading).background(BunnyPalette.field.opacity(0.9)).cornerRadius(8)
                }
            }
        }
    }
    static func verdict(_ verdict: String) -> (String, Color) {
        switch verdict {
        case "PASS": return ("Quality: PASS", BunnyPalette.positive)
        case "FAIL": return ("Quality: FAIL", BunnyPalette.negative)
        default: return ("Quality: no clear result", BunnyPalette.warning)
        }
    }
    private func chip(_ step: [String: Any]) -> some View {
        let state = jsonStr(step, "state"), waits = state.hasPrefix("waiting") || state == "blocked"
        let color = state == "completed" ? BunnyPalette.positive : state == "failed" ? BunnyPalette.negative : waits ? BunnyPalette.warning : ["running", "verifying"].contains(state) ? BunnyPalette.glow : BunnyPalette.muted
        let words = state.replacingOccurrences(of: "_", with: " ")
        return Text(jsonStr(step, "role") + (["completed", "pending"].contains(state) ? "" : " · " + words)).font(.system(size: 11, weight: .semibold)).foregroundColor(color)
            .padding(.horizontal, 8).padding(.vertical, 3).background(BunnyPalette.elevated.opacity(0.6)).clipShape(Capsule())
            .accessibilityValue(words).help(words)
    }

    // MARK: Skills

    private var skills: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                Text("Skills").font(.system(size: 14.5, weight: .bold)).foregroundColor(BunnyPalette.text)
                Text("The texts the agents work by. A change counts from the next plan on. Which agent uses a skill, and whether it may change files, stays fixed.")
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                if let problem = store.studioSkillsProblem { warning(problem) }
                ForEach(Array(store.studioSkills.enumerated()), id: \.offset) { _, skill in row(skill) }
            }
        }
    }

    @ViewBuilder private func row(_ skill: [String: Any]) -> some View {
        let id = jsonStr(skill, "id"), name = jsonStr(skill, "name"), open = store.studioOpenSkill == id, own = jsonBool(skill, "own"), file = jsonStr(skill, "file"), draft = store.studioDrafts[id]
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(name + (own ? " · changed by you" : "") + (draft != nil ? " · not saved yet" : "")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
                Text("\(jsonStr(skill, "agent")) · \(jsonStr(skill, "access") == "read" ? "only reads" : "may change files") · \(jsonStr(skill, "does"))")
                    .font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(2)
            }
            Spacer()
            Button(open ? "Close" : "Read or change") { store.openStudioSkill(open ? nil : id) }
                .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
                .accessibilityLabel("\(open ? "Close" : "Read or change") \(name)")
        }
        if !jsonStr(skill, "problem").isEmpty { warning("No plan can be made with this skill: \(jsonStr(skill, "problem"))") }
        if open {
            TextEditor(text: Binding(get: { store.studioDrafts[id] ?? file }, set: { store.studioDrafts[id] = $0 == file ? nil : $0 }))
                .font(.system(size: 12, design: .monospaced)).scrollContentBackground(.hidden)
                .padding(8).frame(minHeight: 260)
                .background(BunnyPalette.field.opacity(0.9)).cornerRadius(8)
                .accessibilityLabel("Text of \(name)")
            HStack(spacing: 8) {
                Button("Save") { Task { await store.saveStudioSkill(id) } }.buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(store.studioBusy || draft == nil)
                if draft != nil { Button("Discard my typing") { store.studioDrafts[id] = nil }.buttonStyle(GlassSecondaryButtonStyle()).disabled(store.studioBusy) }
                if own { Button("Back to Bunny's text") { Task { await store.resetStudioSkill(id) } }.buttonStyle(GlassSecondaryButtonStyle()).disabled(store.studioBusy) }
            }
            .controlSize(.small)
            if let problem = store.studioSkillProblem { warning(problem) }
        }
    }
}

extension AppStore {
    var studioMissions: [[String: Any]] { missions.filter { jsonDict($0, "studio") != nil } }

    func planStudio() async {
        let goal = studioGoal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !goal.isEmpty, !studioProjectId.isEmpty, !studioBusy else { return }
        studioBusy = true
        defer { studioBusy = false }
        let res = await sendCommand("studio.plan", data: ["goal": goal, "kind": studioKind, "projectId": studioProjectId, "check": studioCheck])
        studioProblem = res.ok ? nil : "No plan was made: \(res.error ?? "Bunny did not answer.")"
        guard res.ok else { return }
        // Somebody may have typed the next goal meanwhile.
        if studioGoal.trimmingCharacters(in: .whitespacesAndNewlines) == goal { studioGoal = "" }
        await refreshState()
    }

    func openStudioSkill(_ id: String?) {
        studioOpenSkill = id
        studioSkillProblem = nil
    }
    func openStudioReport(_ id: String?) async {
        guard let id else { studioReport = nil; return }
        studioReport = (id, [], [], "", nil)
        let res = await sendCommand("studio.report", data: ["id": id])
        guard studioReport?.id == id else { return }
        let data = jsonDict(res.data, "data") ?? res.data, texts = data["reports"] as? [String] ?? []
        studioReport = (id, texts, data["titles"] as? [String] ?? [], jsonStr(data, "work"), res.ok ? nil : "The report could not be read: \(res.error ?? "Bunny did not answer.")")
    }
    func loadStudioSkills() async {
        guard connected else { return }
        let res = await sendCommand("studio.skills", data: [:])
        studioSkillsProblem = takeStudioSkills(res) ? nil : "The skills could not be read: \(res.error ?? "Bunny did not answer.")"
    }
    func saveStudioSkill(_ id: String) async {
        guard let text = studioDrafts[id] else { return }
        // Typed on while it was saving: that part is still a draft.
        if await changeStudioSkill("studio.skill.save", id, ["id": id, "text": text], "Not saved"), studioDrafts[id] == text { studioDrafts[id] = nil }
    }
    func resetStudioSkill(_ id: String) async { _ = await changeStudioSkill("studio.skill.reset", id, ["id": id], "Not changed") }

    private func changeStudioSkill(_ action: String, _ id: String, _ data: [String: Any], _ problem: String) async -> Bool {
        guard !studioBusy else { return false }
        studioBusy = true
        defer { studioBusy = false }
        let res = await sendCommand(action, data: data), done = takeStudioSkills(res)
        if studioOpenSkill == id { studioSkillProblem = done ? nil : "\(problem): \(res.error ?? "Bunny did not answer.")" }
        return done
    }
    private func takeStudioSkills(_ res: CommandResult) -> Bool {
        guard res.ok else { return false }
        studioSkills = jsonArray(jsonDict(res.data, "data") ?? res.data, "skills")
        return true
    }
}
