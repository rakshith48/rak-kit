// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "rak-kit",
  platforms: [.iOS(.v26), .watchOS(.v26), .macOS(.v26)],
  products: [
    .library(name: "RakAuth", targets: ["RakAuth"]),
    .library(name: "RakAuthUI", targets: ["RakAuthUI"]),
    .library(name: "RakAuthTesting", targets: ["RakAuthTesting"]),
  ],
  targets: [
    .target(name: "RakAuth"),
    .target(name: "RakAuthUI", dependencies: ["RakAuth"]),
    .target(name: "RakAuthTesting", dependencies: ["RakAuth"]),
    .testTarget(name: "RakAuthTests", dependencies: ["RakAuth", "RakAuthTesting"]),
  ]
)
