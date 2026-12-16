import XCTest
import FreefallCore
@testable import FreefallCapture

final class PixelBufferTests: XCTestCase {
    func testFillBlacksOutClippedRectangle() {
        var buffer = PixelBufferBGRA(width: 4, height: 3, blue: 200, green: 100, red: 50)
        buffer.fill(PixelRect(x: 2, y: 1, width: 10, height: 10))
        XCTAssertTrue(buffer.pixel(x: 1, y: 1) == (200, 100, 50, 255))
        XCTAssertTrue(buffer.pixel(x: 2, y: 1) == (0, 0, 0, 255))
        XCTAssertTrue(buffer.pixel(x: 3, y: 2) == (0, 0, 0, 255))
        XCTAssertTrue(buffer.pixel(x: 3, y: 0) == (200, 100, 50, 255))
    }

    func testFillOutsideImageIsNoOp() {
        var buffer = PixelBufferBGRA(width: 2, height: 2, red: 9)
        let before = buffer
        buffer.fill(PixelRect(x: 5, y: 5, width: 2, height: 2))
        buffer.fill(PixelRect(x: -3, y: 0, width: 3, height: 2))
        XCTAssertEqual(buffer, before)
    }

    func testCopyingDropsRowPadding() {
        // 2x2 image with 12-byte rows (4 bytes padding).
        var source = [UInt8](repeating: 0xEE, count: 24)
        for row in 0..<2 {
            for col in 0..<2 {
                let i = row * 12 + col * 4
                source[i] = UInt8(row * 2 + col)
                source[i + 1] = 0
                source[i + 2] = 0
                source[i + 3] = 255
            }
        }
        let copy = source.withUnsafeBytes { raw in
            PixelBufferBGRA.copying(from: raw.baseAddress!, width: 2, height: 2, sourceBytesPerRow: 12)
        }
        XCTAssertEqual(copy?.bytesPerRow, 8)
        XCTAssertEqual(copy?.bytes.count, 16)
        XCTAssertEqual(copy?.pixel(x: 1, y: 1).blue, 3)
        XCTAssertEqual(copy?.pixel(x: 0, y: 1).blue, 2)
        XCTAssertNil(source.withUnsafeBytes { PixelBufferBGRA.copying(from: $0.baseAddress!, width: 4, height: 2, sourceBytesPerRow: 12) })
    }

    func testInvalidWrappedBufferIsRejected() {
        XCTAssertNil(PixelBufferBGRA(width: 2, height: 2, bytesPerRow: 4, bytes: [UInt8](repeating: 0, count: 16)))
        XCTAssertNil(PixelBufferBGRA(width: 2, height: 2, bytesPerRow: 8, bytes: [UInt8](repeating: 0, count: 15)))
        XCTAssertNotNil(PixelBufferBGRA(width: 2, height: 2, bytesPerRow: 8, bytes: [UInt8](repeating: 0, count: 16)))
    }

    func testLumaThumbnailAveragesBlocksAndKeepsAspect() {
        var buffer = PixelBufferBGRA(width: 8, height: 4, blue: 255, green: 255, red: 255)
        buffer.fill(PixelRect(x: 0, y: 0, width: 4, height: 4))
        let thumb = buffer.lumaThumbnail(maxWidth: 2, maxHeight: 2)
        XCTAssertEqual(thumb.width, 2)
        XCTAssertEqual(thumb.height, 1)
        XCTAssertEqual(thumb.pixels[0], 0)
        XCTAssertEqual(thumb.pixels[1], 255)
    }

    func testPixelRectHelpers() {
        let a = PixelRect(x: 0, y: 0, width: 10, height: 10)
        let b = PixelRect(x: 5, y: 5, width: 10, height: 10)
        XCTAssertEqual(a.intersection(b), PixelRect(x: 5, y: 5, width: 5, height: 5))
        XCTAssertNil(a.intersection(PixelRect(x: 10, y: 0, width: 5, height: 5)))
        XCTAssertTrue(a.contains(PixelRect(x: 2, y: 2, width: 3, height: 3)))
        XCTAssertEqual(PixelRect(x: 1, y: 2, width: 3, height: 4).flippedVertically(imageHeight: 10), PixelRect(x: 1, y: 4, width: 3, height: 4))
        XCTAssertEqual(PixelRect(x: 0, y: 0, width: -1, height: 3).area, 0)
    }
}

final class RedactionGeometryTests: XCTestCase {
    func testRetinaScaleDoublesPixelCoordinates() {
        // 1440x900 points captured at native Retina (2880x1800 pixels).
        let region = ScreenRect(x: 0, y: 0, w: 1440, h: 900)
        let rect = RedactionGeometry.pixelRect(
            for: ScreenRect(x: 100, y: 200, w: 300, h: 24), region: region, imageWidth: 2880, imageHeight: 1800
        )
        XCTAssertEqual(rect, PixelRect(x: 200, y: 400, width: 600, height: 48))
    }

    func testDownscaledCaptureRoundsOutwards() {
        // 1440 points into 1000 pixels: 0.6944 px/pt.
        let region = ScreenRect(x: 0, y: 0, w: 1440, h: 900)
        let rect = RedactionGeometry.pixelRect(
            for: ScreenRect(x: 101, y: 51, w: 10, h: 10), region: region, imageWidth: 1000, imageHeight: 625
        )!
        let s = 1000.0 / 1440.0
        XCTAssertLessThanOrEqual(Double(rect.x), 101 * s)
        XCTAssertLessThanOrEqual(Double(rect.y), 51 * s)
        XCTAssertGreaterThanOrEqual(Double(rect.maxX), 111 * s)
        XCTAssertGreaterThanOrEqual(Double(rect.maxY), 61 * s)
    }

    func testOffsetRegionOnSecondaryDisplayAndPadding() {
        // Secondary display left of the primary: negative global x.
        let region = ScreenRect(x: -1920, y: 100, w: 800, h: 600)
        let rect = RedactionGeometry.pixelRect(
            for: ScreenRect(x: -1900, y: 150, w: 100, h: 20), region: region, imageWidth: 800, imageHeight: 600, padding: 4
        )
        XCTAssertEqual(rect, PixelRect(x: 16, y: 46, width: 108, height: 28))
    }

    func testClippingAndOutsideRegion() {
        let region = ScreenRect(x: 100, y: 100, w: 200, h: 100)
        XCTAssertNil(RedactionGeometry.pixelRect(for: ScreenRect(x: 0, y: 0, w: 50, h: 50), region: region, imageWidth: 400, imageHeight: 200))
        let clipped = RedactionGeometry.pixelRect(for: ScreenRect(x: 250, y: 150, w: 500, h: 500), region: region, imageWidth: 400, imageHeight: 200)
        XCTAssertEqual(clipped, PixelRect(x: 300, y: 100, width: 100, height: 100))
        XCTAssertNil(RedactionGeometry.pixelRect(for: ScreenRect(x: 150, y: 150, w: 0, h: 10), region: region, imageWidth: 400, imageHeight: 200))
    }

    func testNegativeSizeIsStandardized() {
        let region = ScreenRect(x: 0, y: 0, w: 100, h: 100)
        let rect = RedactionGeometry.pixelRect(for: ScreenRect(x: 50, y: 50, w: -10, h: -20), region: region, imageWidth: 100, imageHeight: 100)
        XCTAssertEqual(rect, PixelRect(x: 40, y: 30, width: 10, height: 20))
    }

    func testPlanFailsClosedOnNonFiniteRect() {
        let region = ScreenRect(x: 0, y: 0, w: 100, h: 50)
        let plan = RedactionGeometry.plan(
            for: [SensitiveRegion(rect: ScreenRect(x: .nan, y: 0, w: 10, h: 10), kind: .secureField)],
            region: region, imageWidth: 200, imageHeight: 100
        )
        XCTAssertTrue(plan.redactsEverything)
        XCTAssertEqual(plan.pixelRects, [PixelRect(x: 0, y: 0, width: 200, height: 100)])
        XCTAssertEqual(plan.maskedRegions, [region])
    }

    func testPlanDropsContainedRectsAndReportsMaskedRegionsInPoints() {
        let region = ScreenRect(x: 0, y: 0, w: 100, h: 100)
        let plan = RedactionGeometry.plan(
            for: [
                SensitiveRegion(rect: ScreenRect(x: 10, y: 10, w: 50, h: 50), kind: .blockedWindow),
                SensitiveRegion(rect: ScreenRect(x: 20, y: 20, w: 10, h: 10), kind: .secureField),
                SensitiveRegion(rect: ScreenRect(x: 10, y: 10, w: 50, h: 50), kind: .markedSensitive),
                SensitiveRegion(rect: ScreenRect(x: 500, y: 500, w: 10, h: 10), kind: .secureField),
            ],
            region: region, imageWidth: 200, imageHeight: 200
        )
        XCTAssertEqual(plan.pixelRects, [PixelRect(x: 20, y: 20, width: 100, height: 100)])
        XCTAssertEqual(plan.maskedRegions, [ScreenRect(x: 10, y: 10, w: 50, h: 50)])
        XCTAssertFalse(plan.redactsEverything)
    }

    func testPlanCoveringWholeImage() {
        let region = ScreenRect(x: 0, y: 0, w: 10, h: 10)
        let plan = RedactionGeometry.plan(
            for: [SensitiveRegion(rect: ScreenRect(x: -5, y: -5, w: 30, h: 30), kind: .blockedWindow)],
            region: region, imageWidth: 20, imageHeight: 20
        )
        XCTAssertTrue(plan.redactsEverything)
        XCTAssertEqual(plan.pixelRects.count, 1)
    }

    func testEmptyPlan() {
        let plan = RedactionGeometry.plan(for: [], region: ScreenRect(x: 0, y: 0, w: 10, h: 10), imageWidth: 10, imageHeight: 10)
        XCTAssertTrue(plan.isEmpty)
        XCTAssertEqual(plan.maskedRegions, [])
    }

    func testSecureFieldCollector() {
        let tree = AXNode(ref: "e1", role: "AXWindow", frame: ScreenRect(x: 0, y: 0, w: 800, h: 600), children: [
            AXNode(ref: "e2", role: "AXTextField", frame: ScreenRect(x: 10, y: 10, w: 200, h: 22)),
            AXNode(ref: "e3", role: "AXTextField", subrole: "AXSecureTextField", frame: ScreenRect(x: 10, y: 40, w: 200, h: 22)),
            AXNode(ref: "e4", role: "AXGroup", frame: ScreenRect(x: 0, y: 100, w: 400, h: 400), children: [
                AXNode(ref: "e5", role: "AXTextField", frame: ScreenRect(x: 10, y: 120, w: 200, h: 22), secure: true),
                AXNode(ref: "e6", role: "AXTextField", frame: ScreenRect(x: 0, y: 0, w: 0, h: 0), secure: true),
            ]),
        ])
        let regions = SensitiveRegionCollector.secureFields(in: tree)
        XCTAssertEqual(regions.map(\.rect), [ScreenRect(x: 10, y: 40, w: 200, h: 22), ScreenRect(x: 10, y: 120, w: 200, h: 22)])
        XCTAssertTrue(regions.allSatisfy { $0.kind == .secureField })

        let marked = SensitiveRegionCollector.regions(in: tree) { $0.ref == "e2" }
        XCTAssertEqual(marked, [SensitiveRegion(rect: ScreenRect(x: 10, y: 10, w: 200, h: 22), kind: .markedSensitive)])
    }

    func testCollectorKeepsNonFiniteSecureFrames() {
        let tree = AXNode(ref: "e1", role: "AXTextField", frame: ScreenRect(x: .infinity, y: 0, w: 10, h: 10), secure: true)
        XCTAssertEqual(SensitiveRegionCollector.secureFields(in: tree).count, 1)
    }
}

final class CaptureSizingTests: XCTestCase {
    func testResolveRegion() {
        let display = ScreenRect(x: 0, y: 0, w: 1440, h: 900)
        XCTAssertEqual(CaptureSizing.resolveRegion(requested: nil, display: display), display)
        XCTAssertEqual(
            CaptureSizing.resolveRegion(requested: ScreenRect(x: 1400, y: 800, w: 200, h: 200), display: display),
            ScreenRect(x: 1400, y: 800, w: 40, h: 100)
        )
        XCTAssertNil(CaptureSizing.resolveRegion(requested: ScreenRect(x: 2000, y: 0, w: 10, h: 10), display: display))
        XCTAssertNil(CaptureSizing.resolveRegion(requested: ScreenRect(x: 0, y: 0, w: .nan, h: 10), display: display))
    }

    func testDisplayRelative() {
        let display = ScreenRect(x: 1440, y: -200, w: 1920, h: 1080)
        XCTAssertEqual(
            CaptureSizing.displayRelative(ScreenRect(x: 1500, y: -100, w: 100, h: 50), display: display),
            ScreenRect(x: 60, y: 100, w: 100, h: 50)
        )
    }

    func testOutputSizeCapsRetinaAndLongEdge() {
        let region = ScreenRect(x: 0, y: 0, w: 1440, h: 900)
        let points = CaptureSizing.outputSize(region: region, nativeScale: 2, maxPixelsPerPoint: 1, maxLongEdgePixels: 1440)
        XCTAssertEqual(points.width, 1440)
        XCTAssertEqual(points.height, 900)
        XCTAssertEqual(points.scale, 1, accuracy: 1e-9)

        let native = CaptureSizing.outputSize(region: region, nativeScale: 2, maxPixelsPerPoint: 2, maxLongEdgePixels: 4000)
        XCTAssertEqual(native.width, 2880)
        XCTAssertEqual(native.height, 1800)
        XCTAssertEqual(native.scaleX, 2, accuracy: 1e-9)

        let capped = CaptureSizing.outputSize(region: region, nativeScale: 2, maxPixelsPerPoint: 2, maxLongEdgePixels: 1280)
        XCTAssertLessThanOrEqual(capped.width, 1280)
        XCTAssertEqual(capped.width % 2, 0)
        XCTAssertEqual(capped.height % 2, 0)
        XCTAssertEqual(Double(capped.width) / Double(capped.height), 1.6, accuracy: 0.01)

        let half = CaptureSizing.outputSize(region: region, nativeScale: 1, resolutionScale: 0.5)
        XCTAssertEqual(half.width, 720)
        XCTAssertEqual(half.height, 450)
    }

    func testOutputSizeHasMinimum() {
        let tiny = CaptureSizing.outputSize(region: ScreenRect(x: 0, y: 0, w: 3, h: 3), nativeScale: 1)
        XCTAssertEqual(tiny.width, 16)
        XCTAssertEqual(tiny.height, 16)
    }
}
