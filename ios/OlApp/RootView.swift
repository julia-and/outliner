import SwiftUI

struct RootView: View {
    @StateObject private var bridge: NativeBridge
    @StateObject private var shell: WebShell
    @State private var report: StorageReport?

    init() {
        let bridge = NativeBridge()
        _bridge = StateObject(wrappedValue: bridge)
        _shell = StateObject(wrappedValue: WebShell(bridge: bridge))
    }

    var body: some View {
        NavigationStack {
            WebViewContainer(webView: shell.webView)
                .ignoresSafeArea(edges: .bottom)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Storage", systemImage: "internaldrive") {
                            Task { report = StorageReport(text: await shell.storageReport()) }
                        }
                    }
                    ToolbarItem(placement: .principal) {
                        OutlineMenu(bridge: bridge, shell: shell)
                    }
                }
                .sheet(item: $report) { report in
                    NavigationStack {
                        ScrollView {
                            Text(report.text)
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding()
                        }
                        .navigationTitle("Storage")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { self.report = nil }
                            }
                        }
                    }
                    .presentationDetents([.medium])
                }
        }
    }
}

/// The first piece of chrome moved outward-in: the outline switcher, rendered
/// as a real nav-bar menu instead of the web app's floating dropdown. The list
/// arrives over the bridge; picking one sends a command back.
private struct OutlineMenu: View {
    @ObservedObject var bridge: NativeBridge
    let shell: WebShell

    var body: some View {
        Menu {
            ForEach(bridge.outlines) { outline in
                Button {
                    shell.send("select-outline", ["id": outline.id])
                } label: {
                    if outline.id == bridge.activeID {
                        Label(outline.name, systemImage: "checkmark")
                    } else {
                        Text(outline.name)
                    }
                }
            }
            Divider()
            Button("New outline", systemImage: "plus") {
                shell.send("new-outline")
            }
        } label: {
            HStack(spacing: 4) {
                Text(bridge.title).font(.headline).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption2)
            }
            .foregroundStyle(.primary)
        }
    }
}

struct StorageReport: Identifiable {
    let id = UUID()
    let text: String
}
