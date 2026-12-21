import AppKit
import SwiftUI

// MARK: - NVIDIA-Labs NOCA (Open Computer Agent) Control Center (CLT-Safe — ZERO @State macros)

struct NocaScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let runs = store.nocaRuns
        let detail = store.selectedNocaRunDetail
        let pendingCall = jsonDict(detail, "pendingCall")
        let observations = jsonDict(detail, "latestObservationByProfile") ?? [:]
        let steps = jsonArray(detail, "steps")
        let evidence = jsonArray(detail, "evidence")
        let assessment = jsonDict(detail, "assessment")

        return VStack(spacing: 12) {
            // Launcher Card
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("NOCA — Open Computer Agent")
                            .font(.system(size: 14.5, weight: .bold))
                        Spacer()
                        Text("state_id · Exact SHA-256 Approval · Evidence-Gated")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                    }

                    HStack(spacing: 8) {
                        TextField("Goal for NOCA (e.g. Inspect repo status and check desktop windows)…", text: $store.nocaGoal)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { Task { await store.planNocaRun() } }

                        Picker("Project", selection: $store.nocaProjectId) {
                            Text("SkyDrive Root").tag("")
                            ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                                let pid = jsonStr(p, "id")
                                let name = jsonStr(p, "name", default: pid)
                                Text(name).tag(pid)
                            }
                        }
                        .frame(width: 155)

                        Button(store.nocaBusy ? "Working…" : "Plan NOCA Run") {
                            Task { await store.planNocaRun() }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(store.nocaBusy || store.nocaGoal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connected)
                    }

                    HStack(spacing: 14) {
                        Toggle("computer_use", isOn: $store.nocaUseComputer)
                            .toggleStyle(.checkbox)
                            .font(.system(size: 11.5, design: .monospaced))
                        Toggle("browser_use", isOn: $store.nocaUseBrowser)
                            .toggleStyle(.checkbox)
                            .font(.system(size: 11.5, design: .monospaced))
                        Toggle("terminal_use", isOn: $store.nocaUseTerminal)
                            .toggleStyle(.checkbox)
                            .font(.system(size: 11.5, design: .monospaced))
                        Spacer()
                        TextField("Optional requirements (one per line or paste)", text: $store.nocaRequirementsText)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 11.5))
                            .frame(maxWidth: 360)
                    }
                }
            }

            // Split: Runs List (left) + Selected Run Inspector (right)
            HStack(alignment: .top, spacing: 12) {
                // Left: Runs List
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Runs (\(runs.count))").font(.headline)
                        Spacer()
                        Button("Refresh") {
                            Task {
                                await store.refreshState()
                                if !store.selectedNocaRunId.isEmpty {
                                    await store.loadNocaRun(store.selectedNocaRunId)
                                }
                            }
                        }
                        .font(.system(size: 11))
                    }

                    ScrollView {
                        VStack(spacing: 6) {
                            if runs.isEmpty {
                                GlassCard {
                                    Text("No NOCA runs yet. Plan a goal above to enforce observation-bound execution, exact-call approvals, and evidence-gated completion.")
                                        .font(.system(size: 12))
                                        .foregroundColor(BunnyPalette.muted)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            ForEach(Array(runs.enumerated()), id: \.offset) { _, r in
                                let rid = jsonStr(r, "id")
                                let status = jsonStr(r, "status", default: "planned")
                                let sel = store.selectedNocaRunId == rid
                                Button {
                                    Task { await store.loadNocaRun(rid) }
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(jsonStr(r, "goal", default: rid))
                                            .font(.system(size: 12, weight: .semibold))
                                            .foregroundColor(BunnyPalette.text)
                                            .lineLimit(2)
                                        HStack {
                                            Text(status.uppercased())
                                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                                .foregroundColor(statusColor(status))
                                            Spacer()
                                            Text("\(jsonInt(r, "completedSteps"))/\(jsonInt(r, "stepCount")) steps · \(jsonInt(r, "evidenceCount")) ev")
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                    }
                                    .padding(9)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(sel ? BunnyPalette.action.opacity(0.32) : BunnyPalette.elevated.opacity(0.55))
                                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(sel ? BunnyPalette.glow : BunnyPalette.border, lineWidth: 1))
                                    .cornerRadius(8)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .frame(width: 285)

                // Right: Selected Run Inspector
                ScrollView {
                    if !detail.isEmpty {
                        let status = jsonStr(detail, "status", default: "planned")
                        let lastErr = jsonStr(detail, "lastError")

                        VStack(alignment: .leading, spacing: 10) {
                            // Header + Action Toolbar
                            GlassCard {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack(alignment: .top) {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(jsonStr(detail, "goal")).font(.headline)
                                            Text("Run \(jsonStr(detail, "id")) · Status: \(status.uppercased())")
                                                .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                                .foregroundColor(statusColor(status))
                                        }
                                        Spacer()
                                    }
                                    if !lastErr.isEmpty {
                                        Text(lastErr)
                                            .font(.system(size: 11))
                                            .foregroundColor(BunnyPalette.warning)
                                    }
                                    HStack(spacing: 8) {
                                        Button("Run Next Step") { Task { await store.stepNocaRun() } }
                                            .buttonStyle(.borderedProminent)
                                            .disabled(store.nocaBusy || pendingCall != nil || status == "uncertain" || status == "stopped")

                                        Button("Assess Evidence") { Task { await store.assessNocaRun() } }
                                            .buttonStyle(.bordered)
                                            .disabled(store.nocaBusy)

                                        if status == "uncertain" {
                                            Button("Reconcile State") { Task { await store.reconcileNocaRun() } }
                                                .buttonStyle(.borderedProminent)
                                                .tint(BunnyPalette.warning)
                                        } else {
                                            Button("Reconcile") { Task { await store.reconcileNocaRun() } }
                                                .buttonStyle(.bordered)
                                                .disabled(store.nocaBusy)
                                        }

                                        Spacer()
                                        Button("Stop") { Task { await store.stopNocaRun() } }
                                            .tint(BunnyPalette.negative)
                                            .disabled(status == "stopped" || status == "completed")
                                    }
                                }
                            }

                            // Exact-Call SHA-256 Approval Alert Card
                            if let pending = pendingCall {
                                VStack(alignment: .leading, spacing: 7) {
                                    HStack {
                                        Label("Exact-Call Approval Required", systemImage: "exclamationmark.shield.fill")
                                            .font(.system(size: 13, weight: .bold))
                                            .foregroundColor(BunnyPalette.warning)
                                        Spacer()
                                        Text("RISK: \(jsonStr(pending, "risk").uppercased())")
                                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                                            .foregroundColor(.black)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 2)
                                            .background(BunnyPalette.warning)
                                            .cornerRadius(4)
                                    }
                                    Text("\(jsonStr(pending, "profile")) · \(jsonStr(pending, "action"))")
                                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                    Text("Bound state_id: \(jsonStr(pending, "stateId")) · callDigest: \(jsonStr(pending, "callDigest").prefix(20))…")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundColor(BunnyPalette.muted)
                                    Text(prettyJSON(pending["args"] ?? [:]))
                                        .font(.system(size: 11, design: .monospaced))
                                        .textSelection(.enabled)
                                        .padding(8)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(BunnyPalette.field)
                                        .cornerRadius(6)
                                    HStack(spacing: 8) {
                                        Button("Approve Exact Call") { Task { await store.approveNocaPendingCall() } }
                                            .buttonStyle(.borderedProminent)
                                            .tint(BunnyPalette.positive)
                                            .disabled(store.nocaBusy)
                                        Button("Deny") { Task { await store.denyNocaPendingCall() } }
                                            .buttonStyle(.bordered)
                                            .tint(BunnyPalette.negative)
                                            .disabled(store.nocaBusy)
                                    }
                                }
                                .padding(12)
                                .background(BunnyPalette.warning.opacity(0.12))
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.warning, lineWidth: 1.5))
                                .cornerRadius(10)
                            }

                            // Active Observations (state_id)
                            if !observations.isEmpty {
                                GlassCard {
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text("Active Observations (state_id)").font(.system(size: 12.5, weight: .bold))
                                        ForEach(Array(observations.keys.sorted()), id: \.self) { prof in
                                            if let obs = observations[prof] as? [String: Any] {
                                                HStack(spacing: 8) {
                                                    Text(prof)
                                                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                                        .foregroundColor(BunnyPalette.glow)
                                                    Text(jsonStr(obs, "stateId"))
                                                        .font(.system(size: 10.5, design: .monospaced))
                                                        .foregroundColor(BunnyPalette.positive)
                                                    Text(jsonStr(obs, "summary"))
                                                        .font(.system(size: 11))
                                                        .foregroundColor(BunnyPalette.muted)
                                                        .lineLimit(1)
                                                    Spacer()
                                                    Text("\(jsonArray(obs, "nodes").count) nodes")
                                                        .font(.system(size: 10, design: .monospaced))
                                                        .foregroundColor(BunnyPalette.subtle)
                                                }
                                            }
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }

                            // Steps Timeline
                            GlassCard {
                                VStack(alignment: .leading, spacing: 7) {
                                    Text("Plan Steps (\(steps.count))").font(.system(size: 12.5, weight: .bold))
                                    ForEach(Array(steps.enumerated()), id: \.offset) { idx, s in
                                        let st = jsonStr(s, "state", default: "pending")
                                        let ro = jsonBool(s, "readOnly")
                                        let out = jsonStr(s, "output")
                                        let err = jsonStr(s, "error")
                                        VStack(alignment: .leading, spacing: 4) {
                                            HStack(spacing: 6) {
                                                Text("\(idx + 1).").font(.system(size: 11, weight: .bold, design: .monospaced))
                                                Text(jsonStr(s, "title")).font(.system(size: 12, weight: .semibold))
                                                Spacer()
                                                Text(ro ? "READ" : "MUTATING")
                                                    .font(.system(size: 9, weight: .bold, design: .monospaced))
                                                    .foregroundColor(ro ? BunnyPalette.positive : BunnyPalette.warning)
                                                Text(jsonStr(s, "profile"))
                                                    .font(.system(size: 9.5, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.glow)
                                                Text(st.uppercased())
                                                    .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                                    .foregroundColor(statusColor(st))
                                            }
                                            if !out.isEmpty {
                                                Text(String(out.prefix(260)))
                                                    .font(.system(size: 10.5, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.muted)
                                                    .textSelection(.enabled)
                                            }
                                            if !err.isEmpty {
                                                Text(err)
                                                    .font(.system(size: 10.5))
                                                    .foregroundColor(BunnyPalette.negative)
                                            }
                                        }
                                        .padding(8)
                                        .background(BunnyPalette.field.opacity(0.75))
                                        .cornerRadius(7)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }

                            // Assessor Verdict
                            if let a = assessment {
                                let passed = jsonBool(a, "passed")
                                GlassCard {
                                    VStack(alignment: .leading, spacing: 6) {
                                        HStack {
                                            Text("Assessor Verdict: \(jsonStr(a, "verdict").uppercased())")
                                                .font(.system(size: 12.5, weight: .bold))
                                                .foregroundColor(passed ? BunnyPalette.positive : BunnyPalette.warning)
                                            Spacer()
                                            Text(jsonStr(a, "summary"))
                                                .font(.system(size: 11))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                        ForEach(Array(jsonArray(a, "requirements").enumerated()), id: \.offset) { _, req in
                                            let rSt = jsonStr(req, "status")
                                            let cites = (req["evidenceIds"] as? [String]) ?? []
                                            VStack(alignment: .leading, spacing: 2) {
                                                HStack {
                                                    Text(rSt == "satisfied" ? "✓" : "○")
                                                        .foregroundColor(rSt == "satisfied" ? BunnyPalette.positive : BunnyPalette.warning)
                                                    Text(jsonStr(req, "text"))
                                                        .font(.system(size: 11.5, weight: .medium))
                                                    Spacer()
                                                    Text(cites.isEmpty ? "no evidence" : cites.joined(separator: ", "))
                                                        .font(.system(size: 9.5, design: .monospaced))
                                                        .foregroundColor(BunnyPalette.subtle)
                                                }
                                            }
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }

                            // Evidence Log
                            GlassCard {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("Evidence Log (\(evidence.count))").font(.system(size: 12.5, weight: .bold))
                                    if evidence.isEmpty {
                                        Text("No evidence recorded yet.")
                                            .font(.system(size: 11.5))
                                            .foregroundColor(BunnyPalette.subtle)
                                    }
                                    ForEach(Array(evidence.suffix(12).reversed().enumerated()), id: \.offset) { _, ev in
                                        HStack(spacing: 8) {
                                            Text(jsonStr(ev, "id"))
                                                .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                .foregroundColor(BunnyPalette.glow)
                                            Text(jsonStr(ev, "kind"))
                                                .font(.system(size: 9.5, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                            Text(jsonStr(ev, "summary"))
                                                .font(.system(size: 11))
                                                .foregroundColor(BunnyPalette.text)
                                                .lineLimit(1)
                                            Spacer()
                                            Text(String(jsonStr(ev, "sha256").prefix(10)))
                                                .font(.system(size: 9.5, design: .monospaced))
                                                .foregroundColor(BunnyPalette.subtle)
                                        }
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    } else {
                        GlassCard {
                            Text("Select a NOCA run on the left to inspect its state_id observations, steps, exact-call SHA-256 approvals, evidence log, and Assessor verdict.")
                                .foregroundColor(BunnyPalette.muted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .padding(18)
        .onAppear {
            if store.selectedNocaRunId.isEmpty, let first = store.nocaRuns.first {
                Task { await store.loadNocaRun(jsonStr(first, "id")) }
            }
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status.lowercased() {
        case "completed": return BunnyPalette.positive
        case "awaiting_approval", "needs_evidence", "uncertain": return BunnyPalette.warning
        case "failed", "denied", "stopped": return BunnyPalette.negative
        case "running", "observing": return BunnyPalette.glow
        default: return BunnyPalette.muted
        }
    }
}
