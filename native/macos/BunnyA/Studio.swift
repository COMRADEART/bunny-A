import SwiftUI

/// The studio: a goal becomes a plan for Lead, Game, Software and Quality. The plan waits under Approvals like every Mission.
/// The skills are the texts the agents work by; the owner can read and change them here.
struct StudioScreen: View {
    @ObservedObject var store: AppStore

    private static let agents: [(name: String, icon: String, does: String)] = [
        ("Lead", "flag.fill", "Writes the brief"), ("Game", "gamecontroller.fill", "Designs and builds games"),
        ("Software", "hammer.fill", "Designs, builds and repairs"), ("Quality", "checkmark.seal.fill", "Tests, and changes nothing"),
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

    private func work(_ mission: [String: Any]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            InlineMissionCard(missionId: jsonStr(mission, "id"), store: store)
            HStack(spacing: 6) {
                ForEach(Array(jsonArray(mission, "steps").enumerated()), id: \.offset) { _, step in
                    let state = jsonStr(step, "state")
                    Text(jsonStr(step, "role")).font(.system(size: 11, weight: .semibold))
                        .foregroundColor(state == "completed" ? BunnyPalette.positive : state == "failed" ? BunnyPalette.negative : state == "running" ? BunnyPalette.glow : BunnyPalette.muted)
                        .padding(.horizontal, 8).padding(.vertical, 3).background(BunnyPalette.elevated.opacity(0.6)).clipShape(Capsule())
                        .accessibilityValue(state.replacingOccurrences(of: "_", with: " "))
                        .help(state.replacingOccurrences(of: "_", with: " "))
                }
            }
        }
    }

    // MARK: Skills

    private var skills: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                Text("Skills").font(.system(size: 14.5, weight: .bold)).foregroundColor(BunnyPalette.text)
                Text("The texts the agents work by. A change counts from the next plan on. Which agent uses a skill, and whether it may change files, stays fixed.")
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                ForEach(Array(store.studioSkills.enumerated()), id: \.offset) { _, skill in row(skill) }
            }
        }
    }

    @ViewBuilder private func row(_ skill: [String: Any]) -> some View {
        let id = jsonStr(skill, "id"), name = jsonStr(skill, "name"), open = store.studioOpenSkill == id, own = jsonBool(skill, "own")
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(name + (own ? " · changed by you" : "")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
                Text("\(jsonStr(skill, "agent")) · \(jsonStr(skill, "access") == "read" ? "only reads" : "may change files") · \(jsonStr(skill, "does"))")
                    .font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(2)
            }
            Spacer()
            Button(open ? "Close" : "Read or change") { store.openStudioSkill(open ? nil : skill) }
                .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
                .accessibilityLabel("\(open ? "Close" : "Read or change") \(name)")
        }
        if !jsonStr(skill, "problem").isEmpty { warning("No plan can be made with this skill: \(jsonStr(skill, "problem"))") }
        if open {
            TextEditor(text: $store.studioSkillText)
                .font(.system(size: 12, design: .monospaced)).scrollContentBackground(.hidden)
                .padding(8).frame(minHeight: 260)
                .background(BunnyPalette.field.opacity(0.9)).cornerRadius(8)
                .accessibilityLabel("Text of \(name)")
            HStack(spacing: 8) {
                Button("Save") { Task { await store.saveStudioSkill(id) } }.buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(store.studioBusy || store.studioSkillText == jsonStr(skill, "file"))
                if own { Button("Back to Bunny's text") { Task { await store.resetStudioSkill(id) } }.buttonStyle(GlassSecondaryButtonStyle()).disabled(store.studioBusy) }
            }
            .controlSize(.small)
            if let problem = store.studioSkillProblem { warning(problem) }
        }
    }
}

extension AppStore {
    var studioMissions: [[String: Any]] { missions.filter { jsonStr($0, "title").hasPrefix("Studio: ") } }

    func planStudio() async {
        let goal = studioGoal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !goal.isEmpty, !studioProjectId.isEmpty, !studioBusy else { return }
        studioBusy = true
        defer { studioBusy = false }
        let res = await sendCommand("studio.plan", data: ["goal": goal, "kind": studioKind, "projectId": studioProjectId])
        studioProblem = res.ok ? nil : "No plan was made: \(res.error ?? "Bunny did not answer.")"
        guard res.ok else { return }
        // Somebody may have typed the next goal meanwhile.
        if studioGoal.trimmingCharacters(in: .whitespacesAndNewlines) == goal { studioGoal = "" }
        await refreshState()
    }

    func openStudioSkill(_ skill: [String: Any]?) {
        studioOpenSkill = skill.map { jsonStr($0, "id") }
        studioSkillText = skill.map { jsonStr($0, "file") } ?? ""
        studioSkillProblem = nil
    }
    func loadStudioSkills() async {
        guard connected else { return }
        _ = takeStudioSkills(await sendCommand("studio.skills", data: [:]))
    }
    func saveStudioSkill(_ id: String) async { await changeStudioSkill("studio.skill.save", id, ["id": id, "text": studioSkillText], "Not saved") }
    func resetStudioSkill(_ id: String) async { await changeStudioSkill("studio.skill.reset", id, ["id": id], "Not changed") }

    private func changeStudioSkill(_ action: String, _ id: String, _ data: [String: Any], _ problem: String) async {
        guard !studioBusy else { return }
        studioBusy = true
        defer { studioBusy = false }
        let sent = studioSkillText, res = await sendCommand(action, data: data), done = takeStudioSkills(res)
        guard studioOpenSkill == id else { return }
        studioSkillProblem = done ? nil : "\(problem): \(res.error ?? "Bunny did not answer.")"
        if done, studioSkillText == sent, let skill = studioSkills.first(where: { jsonStr($0, "id") == id }) { studioSkillText = jsonStr(skill, "file") }
    }
    private func takeStudioSkills(_ res: CommandResult) -> Bool {
        guard res.ok else { return false }
        studioSkills = jsonArray(jsonDict(res.data, "data") ?? res.data, "skills")
        return true
    }
}
