import AppKit
import SwiftUI

/// What Bunny's own browser is doing. The Host holds it in memory; this app keeps nothing of it on disk.
struct BrowserSession: Identifiable, Equatable {
    struct Step: Equatable { let at: Double, text: String, state: String }
    let id: String, kind: String, workId: String, isOpen: Bool, browser: String, title: String, url: String, updatedAt: Double, steps: [Step]

    init(_ row: [String: Any]) {
        id = jsonStr(row, "id"); kind = jsonStr(row, "kind"); workId = jsonStr(row, "workId"); isOpen = jsonBool(row, "open", default: false)
        browser = jsonStr(row, "browser"); title = jsonStr(row, "title"); url = jsonStr(row, "url"); updatedAt = row["updatedAt"] as? Double ?? 0
        steps = jsonArray(row, "steps").map { Step(at: $0["at"] as? Double ?? 0, text: jsonStr($0, "text"), state: jsonStr($0, "state")) }
    }
    var browserName: String { browser == "msedge" ? "Edge" : browser == "chrome" ? "Chrome" : browser.isEmpty ? "" : "Chromium" }
}

struct BrowserLook { let sessions: [BrowserSession]; let pictureOf: String?; let picture: NSImage? }

extension AppStore {
    /// Nil when the Host cannot be reached or does not know the browser view yet.
    func lookAtBrowser(_ id: String?) async -> BrowserLook? {
        var answer: [String: Any]?
        if let standIn { answer = standIn.browser?(id) }
        else if let creds = readCredentials() {
            var parts = URLComponents(string: "http://127.0.0.1:\(creds.port)/browser")!
            if let id { parts.queryItems = [URLQueryItem(name: "id", value: id)] }
            var request = URLRequest(url: parts.url!, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 6)
            request.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
            guard let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        guard let answer, answer["sessions"] is [[String: Any]] else { return nil }
        let picture = jsonDict(answer, "picture")
        return BrowserLook(sessions: jsonArray(answer, "sessions").map(BrowserSession.init), pictureOf: picture.map { jsonStr($0, "id") },
                           picture: picture.flatMap { Data(base64Encoded: jsonStr($0, "data")) }.flatMap(NSImage.init(data:)))
    }

    func browserWorkTitle(_ session: BrowserSession) -> String {
        let work = (session.kind == "mission" ? missions : persistentTasks).first { jsonStr($0, "id") == session.workId }
        let title = work.map { jsonStr($0, "title") } ?? ""
        return title.isEmpty ? (session.kind == "mission" ? "Mission" : "Connected task") : title
    }

    /// A page can stay open for some minutes after its work ended: then there is nothing to stop.
    func browserWorkRuns(_ session: BrowserSession) -> Bool {
        let row = (session.kind == "mission" ? missions : persistentTasks).first { jsonStr($0, "id") == session.workId }
        guard let row else { return session.isOpen }
        return !["completed", "succeeded", "stopped", "failed", "cancelled", "expired"].contains(jsonStr(row, "state", default: jsonStr(row, "status")).lowercased())
    }

    /// Stops the work, not only its page: a page that closed by itself would be opened again by the next step.
    func stopBrowserWork(_ session: BrowserSession) async {
        if session.kind == "mission" { await stopMission(session.workId); return }
        let result = await sendCommand("ptask.cancel", data: ["id": session.workId])
        await refreshState()
        if !result.ok { showToast(result.error ?? "Not stopped") }
    }
}

struct BrowserScreen: View {
    @ObservedObject var store: AppStore
    @State private var sessions: [BrowserSession] = []
    @State private var chosen: String?
    @State private var picture: NSImage?
    @State private var answered: Bool?

    private var current: BrowserSession? { sessions.first { $0.id == chosen } ?? sessions.first { $0.isOpen } ?? sessions.first }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Browser").font(.system(size: 24, weight: .bold))
                    Text("Watch the web pages Bunny opens for Missions and Connected Tasks. Pictures are not saved and stay on this Mac.")
                        .font(.system(size: 12.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                }
                if answered == false, !sessions.isEmpty {
                    Text("Bunny's Host does not answer. This is what was seen last.").font(.system(size: 12.5)).foregroundColor(BunnyPalette.warning)
                }
                if sessions.count > 1 { picker }
                if let current { work(current) } else { empty }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
        }
        .task(id: "\(store.connected) \(store.hostEpoch)") {
            while !Task.isCancelled {
                // The view lives on in a closed window; nobody looks at it there.
                if store.windowShown() { await look() }
                // A quick look while something happens, a slow one otherwise.
                try? await Task.sleep(nanoseconds: sessions.contains(where: \.isOpen) ? 1_000_000_000 : 2_500_000_000)
            }
        }
    }

    private func look() async {
        let asked = current?.id
        let seen = await store.lookAtBrowser(asked)
        guard !Task.isCancelled else { return }
        answered = seen != nil
        guard let seen else { return }
        if sessions != seen.sessions { sessions = seen.sessions }
        // Once shown, a work stays until the owner picks another: Stop must not change its target under the pointer.
        if !sessions.contains(where: { $0.id == chosen }) { chosen = current?.id }
        if seen.pictureOf == current?.id { picture = seen.picture }
        else if asked != current?.id || seen.picture == nil { picture = nil }
    }

    private var empty: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 6) {
                Text(answered == false ? "The browser view is not available" : "No pages yet").font(.system(size: 14, weight: .semibold))
                Text(answered == false ? "Bunny's Host does not answer, or it is an older version." : "When a Mission or Connected Task opens a web page, you see it here and can stop it.")
                    .font(.system(size: 12.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var picker: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(sessions) { one in
                    Button { if one.id != current?.id { picture = nil }; chosen = one.id; Task { await look() } } label: {
                        HStack(spacing: 6) {
                            Circle().fill(one.isOpen ? BunnyPalette.positive : BunnyPalette.muted).frame(width: 7, height: 7).accessibilityHidden(true)
                            Text(verbatim: store.browserWorkTitle(one)).lineLimit(1).frame(maxWidth: 200)
                        }
                    }
                    .buttonStyle(GlassPillButtonStyle())
                    .overlay(Capsule().strokeBorder(one.id == current?.id ? BunnyPalette.glow : .clear, lineWidth: 1.5))
                    .accessibilityLabel(store.browserWorkTitle(one))
                    .accessibilityValue(one.isOpen ? "Page open" : "Page closed")
                    .accessibilityAddTraits(one.id == current?.id ? .isSelected : [])
                }
            }
            .padding(2)
        }
    }

    private func work(_ now: BrowserSession) -> some View {
        let stopping = store.stopStatus((now.kind == "mission" ? "mission.stop:" : "ptask.cancel:") + now.workId)
        return VStack(alignment: .leading, spacing: 14) {
            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        Text(verbatim: store.browserWorkTitle(now)).font(.system(size: 14, weight: .semibold)).lineLimit(2)
                        StatusBadgePill(text: answered == false ? "Seen last" : now.isOpen ? "Page open" : "Page closed", color: answered != false && now.isOpen ? BunnyPalette.positive : BunnyPalette.muted)
                        Spacer(minLength: 8)
                        if store.browserWorkRuns(now) || stopping != nil {
                            Button(stopping ?? "Stop") { Task { await store.stopBrowserWork(now) } }
                                .buttonStyle(GlassDangerButtonStyle()).controlSize(.small).disabled(stopping == "Stopping…")
                                .accessibilityLabel("Stop: \(store.browserWorkTitle(now))")
                        }
                    }
                    // The site whole and on its own: in a long address it could be the part that is left out.
                    if let site = URL(string: now.url)?.host { Text(verbatim: plainLine(site)).font(.system(size: 13, weight: .semibold)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
                    HStack(spacing: 7) {
                        Image(systemName: now.url.hasPrefix("https:") ? "lock.fill" : "globe").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                            .accessibilityLabel(now.url.hasPrefix("https:") ? "Secure connection" : "Web address")
                        // A page chooses its address and title: shown as they are, never as links or formatting.
                        Text(verbatim: now.url.isEmpty ? "No page yet" : now.url).font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        Spacer(minLength: 8)
                        Text(now.browserName).font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                    }
                    .padding(.horizontal, 11).padding(.vertical, 8)
                    .background(BunnyPalette.field, in: RoundedRectangle(cornerRadius: 9))
                    if !now.title.isEmpty { Text(verbatim: now.title).font(.system(size: 12)).foregroundColor(BunnyPalette.muted).lineLimit(1) }
                    if let picture {
                        Image(nsImage: picture).resizable().aspectRatio(contentMode: .fit)
                            .clipShape(RoundedRectangle(cornerRadius: 9))
                            .accessibilityLabel("Picture of the page: \(now.title.isEmpty ? now.url : now.title)")
                    } else {
                        Text(now.isOpen ? "Waiting for a picture of the page" : "There is no picture of this page")
                            .font(.system(size: 12.5)).foregroundColor(BunnyPalette.muted)
                            .frame(maxWidth: .infinity, minHeight: 180)
                            .background(BunnyPalette.field, in: RoundedRectangle(cornerRadius: 9))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Steps").font(.system(size: 14, weight: .semibold))
                    ForEach(Array(now.steps.enumerated().reversed()), id: \.offset) { _, step in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: Self.icon(step.state)).font(.system(size: 11)).foregroundColor(step.state == "failed" ? BunnyPalette.warning : step.state == "done" ? BunnyPalette.positive : BunnyPalette.glow)
                                .accessibilityLabel(step.state == "failed" ? "Did not work" : step.state == "done" ? "Done" : "Running")
                            Text(verbatim: step.text).font(.system(size: 12.5)).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Text(Date(timeIntervalSince1970: step.at / 1000), style: .time).font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    static func icon(_ state: String) -> String { state == "failed" ? "exclamationmark.triangle.fill" : state == "done" ? "checkmark.circle.fill" : "circle.dotted" }
}
