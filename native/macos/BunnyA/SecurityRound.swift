import SwiftUI

/// A security round in the chat: three attackers and a defender work on a copy of one of the owner's projects.
/// Without a round yet it offers the projects. Nothing reaches the project before the owner saw the changes and said yes.
struct InlineSecurityCard: View {
    let messageId: UUID
    let roundId: String?
    @ObservedObject var store: AppStore

    private static let team: [(id: String, name: String, role: String)] = [
        ("spear", "Spear", "Way in"), ("sword", "Sword", "Access"), ("chakra", "Chakra", "Parts"), ("gada", "Gada", "Defender"),
    ]
    /// Fixes can only be applied after they were shown.
    static func mayApply(changes: [[String: Any]]?) -> Bool { !(changes ?? []).isEmpty }

    private var run: [String: Any] { store.securityRounds.first(where: { jsonStr($0, "id") == roundId }) ?? [:] }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if roundId == nil { chooser } else { round }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.positive.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
    }

    // MARK: Choosing a project

    @ViewBuilder private var chooser: some View {
        Text("Which project should they check?").font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
        if store.securityProjects.isEmpty {
            Text("There is no project yet. Add one under Projects first.").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
        }
        ForEach(Array(store.securityProjects.enumerated()), id: \.offset) { _, project in
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(jsonStr(project, "name")).font(.system(size: 12)).foregroundColor(BunnyPalette.text).lineLimit(1)
                    Text(jsonStr(project, "path")).font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted).lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                Button("Start security round") { Task { await store.startSecurityRound(jsonStr(project, "id"), message: messageId) } }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .controlSize(.small)
                    .accessibilityLabel("Start security round for \(jsonStr(project, "name"))")
            }
        }
    }

    // MARK: The round

    @ViewBuilder private var round: some View {
        let status = jsonStr(run, "status", default: store.connected ? "not listed" : "offline")
        let findings = jsonArray(run, "findings")
        HStack(spacing: 8) {
            if status == "running" { ProgressView().controlSize(.small) }
            VStack(alignment: .leading, spacing: 2) {
                Text(run.isEmpty ? "Security round" : jsonStr(run, "activity")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
                Text("\(jsonStr(run, "projectName")) · \(status.capitalized) · \(jsonInt(run, "activeMs") / 60_000) min of work\(TokenWords.used(run).isEmpty ? "" : " · " + TokenWords.used(run))").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
            }
            Spacer()
            if status == "paused" { command("Continue", "securityround.resume") }
            if ["running", "queued", "paused"].contains(status), let roundId {
                Button("Stop") { Task { await store.securityCommand("securityround.stop", roundId) } }.tint(BunnyPalette.negative).controlSize(.small)
            }
        }
        team(working: status == "running" ? jsonStr(run, "by") : "")
        if !jsonStr(run, "reason").isEmpty { Text(jsonStr(run, "reason")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
        group("Found so far", findings.filter { jsonStr($0, "state") == "found" }, BunnyPalette.warning)
        group("Fixed", findings.filter { jsonStr($0, "state") == "fixed" }, BunnyPalette.positive)
        group("Still open", findings.filter { jsonStr($0, "state") == "open" }, BunnyPalette.negative)
        group("Not proven", findings.filter { jsonStr($0, "state") == "unproven" }, BunnyPalette.muted)
        ForEach(run["notes"] as? [String] ?? [], id: \.self) { Text($0).font(.system(size: 11)).foregroundColor(BunnyPalette.muted) }
        if status == "completed" { decision }
    }

    private func team(working: String) -> some View {
        HStack(spacing: 8) {
            ForEach(Self.team, id: \.id) { member in
                let active = member.id == working
                HStack(spacing: 6) {
                    if let image = CharacterArt.image(named: "\(member.id).compact") {
                        Image(nsImage: image).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text(member.name).font(.system(size: 11, weight: .semibold)).foregroundColor(BunnyPalette.text)
                        Text(member.role).font(.system(size: 10)).foregroundColor(BunnyPalette.muted)
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 7).fill(active ? BunnyPalette.positive.opacity(0.18) : BunnyPalette.elevated.opacity(0.6)))
                .overlay(RoundedRectangle(cornerRadius: 7).stroke(active ? BunnyPalette.positive : Color.clear, lineWidth: 1))
                .accessibilityElement(children: .combine)
                .accessibilityValue(active ? "At work" : "")
            }
        }
    }

    @ViewBuilder private func group(_ title: String, _ findings: [[String: Any]], _ color: Color) -> some View {
        if !findings.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(title) (\(findings.count))").font(.system(size: 11.5, weight: .semibold)).foregroundColor(color)
                ForEach(Array(findings.enumerated()), id: \.offset) { _, finding in row(finding) }
            }
        }
    }

    private func row(_ finding: [String: Any]) -> some View {
        let proof = ["browser": "Shown in the browser", "code": "Found in the code, not run"][jsonStr(finding, "proof")] ?? "Not proven"
        let who = Self.team.first(where: { $0.id == jsonStr(finding, "by") })?.name ?? ""
        let note = jsonStr(finding, "note")
        return VStack(alignment: .leading, spacing: 1) {
            Text(jsonStr(finding, "what")).font(.system(size: 12)).foregroundColor(BunnyPalette.text)
            Text(jsonStr(finding, "harm")).font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
            Text("\(jsonStr(finding, "file")), line \(jsonInt(finding, "line")) · \(proof) · \(who)").font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted)
            if !note.isEmpty && note != jsonStr(finding, "harm") { Text(note).font(.system(size: 11)).foregroundColor(BunnyPalette.warning) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .help(jsonStr(finding, "quote"))
    }

    // MARK: The owner's decision

    @ViewBuilder private var decision: some View {
        let id = roundId ?? "", decided = jsonStr(run, "decision"), changed = run["changed"] as? [String] ?? []
        let changes = store.securityChanges[id], conflicts = store.securityConflicts[id] ?? [], refused = jsonArray(run, "refused")
        if !changed.isEmpty && decided.isEmpty {
            HStack(spacing: 8) {
                Button("Show changes") { Task { await store.loadSecurityChanges(id) } }.buttonStyle(GlassSecondaryButtonStyle())
                Button("Apply fixes") { Task { await store.applySecurityFixes(id, leaveOut: false) } }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(!Self.mayApply(changes: changes) || !conflicts.isEmpty)
                    .help(Self.mayApply(changes: changes) ? "Writes these changes into your project" : "Look at the changes first")
                command("Keep as it is", "securityround.keep")
            }
            .controlSize(.small)
            Text("Your project has not been changed.").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
        }
        if decided.isEmpty, !conflicts.isEmpty {
            Text("Nothing was written yet. \(conflicts.count == 1 ? "1 file would stay as it is" : "\(conflicts.count) files would stay as they are"):").font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning)
            ForEach(Array(conflicts.enumerated()), id: \.offset) { _, item in
                Text("\(jsonStr(item, "file")): \(jsonStr(item, "why"))").font(.system(size: 11)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
            }
            Button("Apply the other fixes") { Task { await store.applySecurityFixes(id, leaveOut: true) } }.buttonStyle(GlassPrimaryButtonStyle()).controlSize(.small)
        }
        if decided == "applied" {
            HStack(spacing: 8) {
                Text("The fixes are in your project.").font(.system(size: 11.5)).foregroundColor(BunnyPalette.positive)
                Spacer()
                command("Undo", "securityround.undo")
            }
        }
        if decided == "undone" { Text(refused.isEmpty ? "Undone. Your project is as it was before." : "Undone, except for these files:").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
        if decided == "kept" { Text("Your project was left as it is.").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
        if !decided.isEmpty {
            ForEach(Array(refused.enumerated()), id: \.offset) { _, item in
                Text("\(jsonStr(item, "file")): \(jsonStr(item, "why"))").font(.system(size: 11)).foregroundColor(BunnyPalette.warning)
            }
        }
        if let changes, decided.isEmpty { ForEach(Array(changes.enumerated()), id: \.offset) { _, change in changeView(change) } }
    }

    private func changeView(_ change: [String: Any]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(jsonStr(change, "file")).font(.system(size: 11, weight: .semibold)).foregroundColor(BunnyPalette.text).padding(.bottom, 3)
            ForEach(Array(jsonArray(change, "lines").prefix(200).enumerated()), id: \.offset) { _, line in
                let kind = jsonStr(line, "kind"), color = kind == "+" ? BunnyPalette.positive : (kind == "-" ? BunnyPalette.negative : BunnyPalette.muted)
                Text("\(kind) \(jsonStr(line, "text"))").font(.system(size: 10.5, design: .monospaced)).foregroundColor(color)
                    .frame(maxWidth: .infinity, alignment: .leading).background(color.opacity(kind == "+" || kind == "-" ? 0.10 : 0))
            }
            if jsonArray(change, "lines").count > 200 { Text("… and \(jsonArray(change, "lines").count - 200) more lines").font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted) }
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 7).fill(BunnyPalette.elevated.opacity(0.6)))
        .textSelection(.enabled)
    }

    private func command(_ title: String, _ action: String) -> some View {
        Button(title) { Task { await store.securityCommand(action, roundId ?? "") } }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
    }
}

extension AppStore {
    var securityRounds: [[String: Any]] { jsonArray(jsonDict(snapshot, "security") ?? [:], "runs") }

    /// Opens the card. With a project's name it starts at once.
    func openSecurity(_ name: String) async {
        let res = await sendCommand("securityround.projects", data: [:])
        if res.ok { securityProjects = jsonArray(jsonDict(res.data, "data") ?? res.data, "projects") } else { showToast(res.error ?? "Your projects could not be read.") }
        let message = ChatMessage(speaker: "Bunny Security", isUser: false, text: "Three agents look for weak spots in a copy of your project, and one fixes them there. The copy has no internet. Your project only changes if you say so.", meta: "Security round · local", showsSecurity: true)
        chatMessages.append(message)
        guard !name.isEmpty else { return }
        let found = securityProjects.filter { jsonStr($0, "name").caseInsensitiveCompare(name) == .orderedSame }
        if found.count == 1 { await startSecurityRound(jsonStr(found[0], "id"), message: message.id) } else { showToast("Choose the project in the list.") }
    }

    func startSecurityRound(_ project: String, message: UUID) async {
        let res = await sendCommand("securityround.start", data: ["projectId": project])
        guard res.ok, let run = jsonDict(jsonDict(res.data, "data") ?? res.data, "run") else { showToast(res.error ?? "The security round was not started."); return }
        if let index = chatMessages.firstIndex(where: { $0.id == message }) { chatMessages[index].linkedSecurityId = jsonStr(run, "id") }
        await refreshState()
    }

    func securityCommand(_ action: String, _ id: String) async {
        let res = await sendCommand(action, data: ["id": id])
        if !res.ok { showToast(res.error ?? "That did not work.") }
        await refreshState()
    }

    func loadSecurityChanges(_ id: String) async {
        let res = await sendCommand("securityround.report", data: ["id": id])
        guard res.ok else { showToast(res.error ?? "The changes could not be read."); return }
        securityChanges[id] = jsonArray(jsonDict(res.data, "data") ?? res.data, "changes")
    }

    func applySecurityFixes(_ id: String, leaveOut: Bool) async {
        let res = await sendCommand("securityround.apply", data: ["id": id, "leaveOut": leaveOut])
        guard res.ok else { showToast(res.error ?? "The fixes were not applied."); return }
        let data = jsonDict(res.data, "data") ?? res.data, written = data["written"] as? [String] ?? []
        securityConflicts[id] = written.isEmpty ? jsonArray(data, "refused") : nil
        await refreshState()
    }
}
