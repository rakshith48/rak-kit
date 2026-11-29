// swift-tools-version: 6.2
import PackageDescription

// A stand-in app module that adopts the kit the way an app does. CI builds it for iOS and
// watchOS (device and simulator), which `swift test` on the Mac and Linux can't cover: watch
// devices are 32-bit Int (arm64_32).
let package = Package(
  name: "RakAuthSample",
  platforms: [.iOS(.v26), .watchOS(.v26), .macOS(.v26)],
  products: [.library(name: "RakAuthSample", targets: ["RakAuthSample"])],
  dependencies: [.package(path: "../..")],
  targets: [
    .target(
      name: "RakAuthSample",
      dependencies: [
        .product(name: "RakAuth", package: "rak-kit"),
        .product(name: "RakAuthUI", package: "rak-kit"),
        .product(name: "RakAuthTesting", package: "rak-kit"),
      ])
  ]
)
