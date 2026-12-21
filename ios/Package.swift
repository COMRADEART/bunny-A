// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BunnyACompanion",
    platforms: [
        .iOS(.v16),
        .macOS(.v14),
    ],
    products: [
        .library(name: "BunnyCompanionCore", targets: ["BunnyCompanionCore"]),
    ],
    targets: [
        .target(
            name: "BunnyCompanionCore",
            path: "Sources/BunnyCompanionCore"
        ),
    ]
)
