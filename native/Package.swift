// swift-tools-version:5.9
// The coach server's request rules (CoachHTTP.swift), its load protection (CoachQueue.swift) and their tests.
// Foundation only, so the tests run on any OS:
//   swift test --package-path native
// The app and the dev bridge are built with swiftc by scripts/build-app.sh and `npm run coach`, not by this package.
import PackageDescription

let package = Package(
    name: "GnomusCoach",
    targets: [
        .testTarget(
            name: "CoachHTTPTests", path: ".",
            sources: [
                "CoachHTTP.swift", "CoachQueue.swift", "tests/CoachHTTPTests.swift", "tests/CoachQueueTests.swift",
            ]
        ),
    ]
)
