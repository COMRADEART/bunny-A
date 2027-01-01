import SwiftUI

/// The words of the Models page, apart from the view so that a test can read them.
enum ModelWords {
    static let tabs: [(id: String, title: String)] = [("installed", "Installed"), ("chat", "Chat"), ("coding", "Coding"), ("vision", "Vision"), ("search", "Memory search"), ("more", "Hugging Face")]

    static func size(_ bytes: Double) -> String {
        if bytes <= 0 { return "size unknown" }
        return bytes < 1e9 ? "\(max(1, Int((bytes / 1e6).rounded()))) MB" : String(format: "%.1f GB", bytes / 1e9)
    }
    static func fit(_ fit: String) -> String {
        ["well": "Runs well", "tight": "Tight", "big": "Too big", "disk": "Not enough disk"][fit] ?? ""
    }
    static func explain(_ fit: String) -> String {
        [
            "well": "Fits easily in the memory of this computer.",
            "tight": "Works, but close other large apps first. It can be slow.",
            "big": "Needs more memory than this computer has. Very slow, or it does not start.",
            "disk": "There is not enough free space on the disk.",
        ][fit] ?? "The size could not be read."
    }
    /// Memory in the units Apple uses for it, disk space in the units of the Finder.
    static func computer(_ computer: [String: Any]) -> String {
        guard jsonDouble(computer, "memory") > 0 else { return "" }
        let card = jsonDouble(computer, "graphics")
        return ["\(Int((jsonDouble(computer, "memory") / 1_073_741_824).rounded())) GB memory", card > 0 ? "\(Int((card / 1_073_741_824).rounded())) GB on the graphics card" : "", "\(Int(jsonDouble(computer, "diskFree") / 1e9)) GB free on the disk"]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    static func progress(_ row: [String: Any]) -> String {
        let got = jsonDouble(row, "got"), all = jsonDouble(row, "size"), reason = jsonStr(row, "reason")
        switch jsonStr(row, "status") {
        case "waiting": return "Waits for the download before it"
        case "running": return got <= 0 ? "Starting" : got >= all ? "Checking the files" : "\(Int(got / all * 100)) % · \(size(got)) of \(size(all))"
        case "done": return "Downloaded. You can use it now."
        case "stopped": return reason.isEmpty ? "Stopped at \(all > 0 ? Int(got / all * 100) : 0) %" : reason
        default: return reason
        }
    }
    /// The levels of thinking, as the Host names them. Without a choice a model thinks as little as it can.
    static func thinking(_ level: String) -> String { level.isEmpty ? "Automatic" : level.prefix(1).uppercased() + level.dropFirst() }
    static func title(_ name: String) -> String {
        guard name.hasPrefix("hf.co/") else { return name.hasSuffix(":latest") ? String(name.dropLast(7)) : name }
        return String(name.split(separator: "/").last ?? "")
    }
}

/// Find, download and delete local models. The size and whether it fits stand there before anything is downloaded.
struct ModelStoreCard: View {
    @ObservedObject var store: AppStore
    @State private var tab = "installed"
    @State private var words = ""
    @State private var searching = false
    @State private var asking: Asking?

    init(store: AppStore, tab: String = "installed") { self.store = store; _tab = State(initialValue: tab) }

    /// A question before something that is large or cannot be undone.
    private struct Asking { let name: String, title: String, detail: String, button: String, action: String, data: [String: Any], danger: Bool }

    private var shop: [String: Any] { store.modelStore }
    private var downloads: [[String: Any]] { jsonArray(shop, "downloads") }
    private var active: Bool { downloads.contains { ["running", "waiting"].contains(jsonStr($0, "status")) } }

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Local models").font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                    Spacer()
                    Text(ModelWords.computer(jsonDict(shop, "computer") ?? [:])).font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                }
                if !jsonStr(shop, "problem").isEmpty { Text(jsonStr(shop, "problem")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
                ForEach(Array(downloads.enumerated()), id: \.offset) { _, row in download(row) }
                SegmentedFieldDock(options: ModelWords.tabs.map(\.id), selection: $tab, label: { id in ModelWords.tabs.first { $0.id == id }?.title ?? id })
                switch tab {
                case "installed": installed
                case "more": more
                default: ForEach(Array(jsonArray(shop, "suggested").filter { jsonStr($0, "kind") == tab }.enumerated()), id: \.offset) { _, row in offer(row, about: [jsonStr(row, "about"), jsonStr(row, "licence")].filter { !$0.isEmpty }.joined(separator: " · ")) }
                }
                Text("The models run on this computer. Bunny only asks Ollama and Hugging Face for the sizes and files, and downloads nothing by itself.").font(.system(size: 11)).foregroundColor(BunnyPalette.subtle)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { _ = await store.modelStoreCommand("models.open") }
        .task(id: active) {
            while active, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if !Task.isCancelled { await store.refreshState() }
            }
        }
        .confirmationDialog(asking?.title ?? "", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible, presenting: asking) { ask in
            Button(ask.button, role: ask.danger ? .destructive : nil) { send(ask.action, ask.data) }
            Button("Cancel", role: .cancel) {}
        } message: { Text($0.detail) }
    }

    private func send(_ action: String, _ data: [String: Any]) { Task { _ = await store.modelStoreCommand(action, data) } }

    // MARK: Rows

    @ViewBuilder private var installed: some View {
        let rows = jsonArray(shop, "installed")
        if rows.isEmpty { Text(jsonStr(shop, "problem").isEmpty ? "No local model yet. Choose one under Chat." : "").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            let name = jsonStr(row, "name"), size = ModelWords.size(jsonDouble(row, "size"))
            let levels = (row["levels"] as? [String]) ?? [], level = jsonStr(row, "level")
            line(name, detail: "", size: size, fit: jsonStr(row, "fit"), before: {
                if levels.count > 1 {
                    Menu("Thinking: \(ModelWords.thinking(level))") {
                        ForEach([""] + levels, id: \.self) { one in Button(ModelWords.thinking(one)) { send("models.think", ["name": name, "level": one]) } }
                    }
                    .menuStyle(.borderlessButton).fixedSize().font(.system(size: 11.5)).accessibilityLabel("Thinking of \(ModelWords.title(name)): \(ModelWords.thinking(level))")
                    .help("How much this model thinks before it answers in the chat and in tasks. More thinking is slower. Automatic thinks as little as the model can.")
                }
            }) {
                Button("Delete") { asking = Asking(name: name, title: "Delete \(ModelWords.title(name))?", detail: "This frees \(size). You can download it again later.", button: "Delete", action: "models.delete", data: ["name": name, "confirmed": true], danger: true) }
                    .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).accessibilityLabel("Delete \(ModelWords.title(name))")
            }
        }
    }

    @ViewBuilder private var more: some View {
        let found = jsonDict(shop, "found") ?? [:], rows = jsonArray(found, "models")
        HStack(spacing: 8) {
            TextField("Search Hugging Face, for example: qwen coder", text: $words).glassInputWell().onSubmit(search)
            Button(searching ? "Searching…" : "Search", action: search).buttonStyle(GlassPrimaryButtonStyle()).disabled(searching || words.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        Text("Anyone can publish there. Choose a publisher you know.").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
        if !jsonStr(found, "problem").isEmpty { Text(jsonStr(found, "problem")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
        else if !found.isEmpty && rows.isEmpty { Text("Nothing found that can run here.").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            offer(row, about: ["by \(jsonStr(row, "publisher"))", jsonStr(row, "licence").isEmpty ? "" : "licence \(jsonStr(row, "licence"))"].filter { !$0.isEmpty }.joined(separator: " · "))
        }
    }

    private func search() {
        guard !searching else { return }
        searching = true
        Task { _ = await store.modelStoreCommand("models.search", ["words": words]); searching = false }
    }

    @ViewBuilder private func offer(_ row: [String: Any], about: String) -> some View {
        let name = jsonStr(row, "name"), size = ModelWords.size(jsonDouble(row, "size")), fit = jsonStr(row, "fit")
        line(name, detail: about, size: jsonBool(row, "locked") ? "" : size, fit: fit) {
            if jsonBool(row, "installed") { Text("Installed").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
            else if jsonBool(row, "locked") { Text("Needs an account").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
            else if !downloads.contains(where: { jsonStr($0, "name") == name && jsonStr($0, "status") != "done" }) {
                Button("Download") {
                    asking = Asking(name: name, title: "Download \(ModelWords.title(name))?", detail: "\(size). \(ModelWords.explain(fit))", button: fit == "big" ? "Download anyway" : "Download", action: "models.download", data: ["name": name, "anyway": fit == "big"], danger: false)
                }
                .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).disabled(fit.isEmpty || fit == "disk").accessibilityLabel("Download \(ModelWords.title(name)), \(size)")
            }
        }
    }

    private func line<Action: View>(_ name: String, detail: String, size: String, fit: String, @ViewBuilder action: () -> Action) -> some View {
        line(name, detail: detail, size: size, fit: fit, before: { EmptyView() }, action: action)
    }
    private func line<Before: View, Action: View>(_ name: String, detail: String, size: String, fit: String, @ViewBuilder before: () -> Before, @ViewBuilder action: () -> Action) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(ModelWords.title(name)).font(.system(size: 12, weight: .medium)).foregroundColor(BunnyPalette.text).lineLimit(1).truncationMode(.middle).help(name)
                if !detail.isEmpty { Text(detail).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(2) }
            }
            Spacer()
            before()
            Text(size).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
            Text(ModelWords.fit(fit)).font(.system(size: 11.5, weight: .medium)).foregroundColor(fit == "well" ? BunnyPalette.positive : fit == "tight" ? BunnyPalette.warning : BunnyPalette.negative)
                .frame(width: 96, alignment: .leading).help(ModelWords.explain(fit))
            action().frame(width: 112, alignment: .trailing)
        }
        .padding(8).background(BunnyPalette.field).cornerRadius(8)
    }

    @ViewBuilder private func download(_ row: [String: Any]) -> some View {
        let name = jsonStr(row, "name"), status = jsonStr(row, "status"), running = status == "running" || status == "waiting"
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(ModelWords.title(name)).font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text).lineLimit(1).truncationMode(.middle)
                Text(ModelWords.progress(row)).font(.system(size: 11.5)).foregroundColor(status == "failed" ? BunnyPalette.warning : BunnyPalette.muted)
                Spacer()
                if status == "stopped" || status == "failed" { Button("Continue") { send("models.download", ["name": name, "anyway": true]) }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small) }
                Button(running ? "Stop" : status == "done" ? "OK" : "Remove from list") { send("models.stop", ["name": name]) }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
            }
            if status != "done" { ProgressView(value: min(jsonDouble(row, "got"), max(1, jsonDouble(row, "size"))), total: max(1, jsonDouble(row, "size"))).accessibilityLabel("Download of \(ModelWords.title(name))") }
        }
        .padding(8).background(BunnyPalette.field).cornerRadius(8)
    }
}
