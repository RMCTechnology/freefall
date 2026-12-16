import Foundation
import XCTest
@testable import FreefallAppKit
import FreefallCore

private let display = ScreenRect(x: 0, y: 0, w: 1440, h: 900)

final class OverlayStoreTests: XCTestCase {
    func testShowReplaceClearAndExpire() {
        var store = OverlayStore()
        store.show(OverlayShowPayload(overlayId: "a", items: [.pointer(anchor: .ref("e5"), label: nil)], ttlMs: 1000), nowMs: 0)
        store.show(OverlayShowPayload(overlayId: "b", items: [.caption(text: "Hi", anchor: nil, position: .top)]), nowMs: 0)
        XCTAssertEqual(store.groups.map(\.id), ["a", "b"])
        XCTAssertEqual(store.nextExpiryMs, 1000)

        // Replacing keeps the position (order) and updates the ttl.
        store.show(OverlayShowPayload(overlayId: "a", items: [], ttlMs: 5000), nowMs: 100)
        XCTAssertEqual(store.groups.map(\.id), ["a", "b"])
        XCTAssertEqual(store.groups[0].order, 1)
        XCTAssertEqual(store.nextExpiryMs, 5100)

        XCTAssertFalse(store.expire(nowMs: 5000))
        XCTAssertTrue(store.expire(nowMs: 5100))
        XCTAssertEqual(store.groups.map(\.id), ["b"])
        XCTAssertFalse(store.clear(overlayId: "missing"))
        XCTAssertTrue(store.clear(overlayId: nil))
        XCTAssertTrue(store.isEmpty)
    }

    func testBounds() {
        var store = OverlayStore()
        let many = (0..<50).map { OverlayItem.caption(text: "\($0)", anchor: nil, position: .bottom) }
        store.show(OverlayShowPayload(overlayId: "big", items: many), nowMs: 0)
        XCTAssertEqual(store.groups[0].items.count, OverlayStore.maxItemsPerGroup)
        for index in 0..<12 { store.show(OverlayShowPayload(overlayId: "g\(index)", items: []), nowMs: 0) }
        XCTAssertEqual(store.groups.count, OverlayStore.maxGroups)
        XCTAssertEqual(store.groups.last?.id, "g11")
    }
}

final class OverlayLayoutTests: XCTestCase {
    private func group(_ id: String, _ items: [OverlayItem], order: Int = 1) -> OverlayGroup {
        OverlayGroup(id: id, items: items, expiresAtMs: nil, order: order)
    }

    func testHighlightAndLabel() {
        let target = ScreenRect(x: 100, y: 200, w: 80, h: 30)
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [.highlight(anchor: .ref("e5"), shape: .box, label: "Send")])],
            anchors: [.ref("e5"): target],
            displays: [display]
        )
        XCTAssertEqual(scene.highlights.count, 1)
        let highlight = scene.highlights[0]
        XCTAssertEqual(highlight.id, "g#0")
        XCTAssertEqual(highlight.rect, ScreenRect(x: 94, y: 194, w: 92, h: 42))
        XCTAssertEqual(highlight.shape, .box)
        let label = try! XCTUnwrap(highlight.labelFrame)
        XCTAssertLessThan(label.y + label.h, highlight.rect.y + 0.1, "label sits above the highlight")
    }

    func testPointAnchorsBecomeCircles() {
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [.highlight(anchor: .point(ScreenPoint(x: 50, y: 60)), shape: .box, label: nil)])],
            anchors: [.point(ScreenPoint(x: 50, y: 60)): ScreenRect(x: 50, y: 60, w: 0, h: 0)],
            displays: [display]
        )
        XCTAssertEqual(scene.highlights.first?.shape, .circle)
        XCTAssertEqual(scene.highlights.first?.rect.center, ScreenPoint(x: 50, y: 60))
    }

    func testUnresolvedAnchorsAreSkipped() {
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [
                .highlight(anchor: .ref("gone"), shape: .box, label: nil),
                .pointer(anchor: .ref("gone"), label: nil),
                .caption(text: "Click Send", anchor: .ref("gone"), position: .near),
                .caption(text: "   ", anchor: nil, position: .top),
            ])],
            anchors: [:],
            displays: []
        )
        XCTAssertTrue(scene.highlights.isEmpty)
        XCTAssertTrue(scene.pointers.isEmpty)
        XCTAssertEqual(scene.captions.count, 1, "near caption falls back to the bottom; blank captions are dropped")
        let caption = scene.captions[0]
        XCTAssertGreaterThan(caption.frame.y, OverlayLayoutEngine.defaultDisplay.h / 2)
    }

    func testPointerGlidesFromPreviousPosition() {
        let target = ScreenRect(x: 400, y: 300, w: 40, h: 20)
        let first = OverlayLayoutEngine.layout(
            groups: [group("g", [.pointer(anchor: .ref("e5"), label: "Here")])],
            anchors: [.ref("e5"): target],
            displays: [display]
        )
        let pointer = try! XCTUnwrap(first.pointers.first)
        XCTAssertEqual(pointer.tip, target.center)
        XCTAssertNotEqual(pointer.start, pointer.tip)
        XCTAssertNotNil(pointer.labelFrame)

        let again = OverlayLayoutEngine.layout(
            groups: [group("g", [.pointer(anchor: .ref("e5"), label: nil)])],
            anchors: [.ref("e5"): target],
            displays: [display],
            previousPointer: ScreenPoint(x: 10, y: 10)
        )
        XCTAssertEqual(again.pointers.first?.start, ScreenPoint(x: 10, y: 10))
    }

    func testCaptionsDoNotOverlap() {
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [
                .caption(text: "First caption at the top", anchor: nil, position: .top),
                .caption(text: "Second caption at the top", anchor: nil, position: .top),
            ])],
            anchors: [:],
            displays: [display]
        )
        XCTAssertEqual(scene.captions.count, 2)
        XCTAssertFalse(CoordinateGeometry.intersects(scene.captions[0].frame, scene.captions[1].frame))
        for caption in scene.captions {
            XCTAssertGreaterThanOrEqual(caption.frame.y, 28, "below the menu bar")
            XCTAssertLessThanOrEqual(caption.frame.x + caption.frame.w, display.w)
        }
    }

    func testNearCaptionGoesAboveWhenNoRoomBelow() {
        let target = ScreenRect(x: 600, y: 860, w: 100, h: 30)
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [.caption(text: "Press here", anchor: .ref("e9"), position: .near)])],
            anchors: [.ref("e9"): target],
            displays: [display]
        )
        let frame = try! XCTUnwrap(scene.captions.first?.frame)
        XCTAssertLessThan(frame.y + frame.h, target.y)
    }

    func testCaptionSizeWraps() {
        let short = OverlayLayoutEngine.captionSize(for: "Hi")
        XCTAssertEqual(short.w, 120, "minimum width")
        XCTAssertEqual(short.h, 21 + 24)
        let long = OverlayLayoutEngine.captionSize(for: String(repeating: "word ", count: 60))
        XCTAssertLessThanOrEqual(long.w, 420, "maximum width")
        XCTAssertGreaterThan(long.w, 300)
        XCTAssertGreaterThan(long.h, 3 * 21)
        XCTAssertEqual(OverlayLayoutEngine.captionSize(for: "a\nb").h, 2 * 21 + 24)
    }

    func testMultiDisplayLocalization() {
        let second = ScreenRect(x: 1440, y: 0, w: 1920, h: 1080)
        let scene = OverlayLayoutEngine.layout(
            groups: [group("g", [.highlight(anchor: .rect(ScreenRect(x: 1500, y: 100, w: 50, h: 50)), shape: .box, label: nil)])],
            anchors: [.rect(ScreenRect(x: 1500, y: 100, w: 50, h: 50)): ScreenRect(x: 1500, y: 100, w: 50, h: 50)],
            displays: [display, second]
        )
        XCTAssertTrue(scene.localized(to: display).isEmpty)
        let local = scene.localized(to: second)
        XCTAssertEqual(local.highlights.first?.rect.x, 1500 - 6 - 1440)
    }

    func testGeometryHelpers() {
        let rect = ScreenRect(x: 10, y: 20, w: 30, h: 40)
        XCTAssertEqual(CoordinateGeometry.flip(CoordinateGeometry.flip(rect, primaryHeight: 900), primaryHeight: 900), rect)
        XCTAssertEqual(CoordinateGeometry.flip(rect, primaryHeight: 900).y, 840)
        XCTAssertEqual(CoordinateGeometry.overlapArea(rect, ScreenRect(x: 20, y: 30, w: 100, h: 100)), 20 * 30)
        XCTAssertEqual(CoordinateGeometry.clamp(ScreenRect(x: -50, y: 2000, w: 100, h: 100), into: display, margin: 10), ScreenRect(x: 10, y: 790, w: 100, h: 100))
        XCTAssertEqual(CoordinateGeometry.display(for: ScreenRect(x: 5000, y: 5000, w: 1, h: 1), in: [display]), display)
    }
}

final class OverlayAnchorResolverTests: XCTestCase {
    func testAccessibilityAndStaticResolution() async {
        let reader = FakeAccessibility()
        let resolver = AccessibilityAnchorResolver(reader: reader, domResolver: { ref, _ in
            ref == "d1" ? ScreenRect(x: 1, y: 2, w: 3, h: 4) : nil
        })
        let send = await resolver.frame(for: .ref("e5"))
        XCTAssertEqual(send, ScreenRect(x: 10, y: 40, w: 40, h: 28))
        let missing = await resolver.frame(for: .ref("nope"))
        XCTAssertNil(missing)
        let dom = await resolver.frame(for: .domRef("d1", tabId: 3))
        XCTAssertEqual(dom, ScreenRect(x: 1, y: 2, w: 3, h: 4))

        let fixed = StaticAnchorResolver()
        let ref = await fixed.frame(for: .ref("e5"))
        XCTAssertNil(ref)
        let invalid = await fixed.frame(for: .rect(ScreenRect(x: .nan, y: 0, w: 1, h: 1)))
        XCTAssertNil(invalid)

        let groups = [OverlayGroup(id: "g", items: [
            .highlight(anchor: .ref("e5"), shape: .box, label: nil),
            .pointer(anchor: .ref("e5"), label: nil),
            .caption(text: "x", anchor: .ref("e3"), position: .near),
        ], expiresAtMs: nil, order: 1)]
        let all = await resolver.resolveAll(in: groups)
        XCTAssertEqual(Set(all.keys), [.ref("e5"), .ref("e3")])
    }
}

final class TeachingOverlayPresenterTests: XCTestCase {
    func testShowClearAndActivity() async {
        let renderer = FakeRenderer()
        let clock = ManualClock()
        let presenter = TeachingOverlayPresenter(renderer: renderer, clock: clock, refreshIntervalMs: 50)
        await presenter.setResolver(AccessibilityAnchorResolver(reader: FakeAccessibility()))

        await presenter.setActivity(.acting)
        XCTAssertEqual(renderer.last?.border, .acting)

        await presenter.show(OverlayShowPayload(overlayId: "o1", items: [
            .highlight(anchor: .ref("e5"), shape: .box, label: "Send"),
            .caption(text: "Click Send to deliver the message", anchor: .ref("e5"), position: .near),
        ]))
        XCTAssertEqual(renderer.last?.scene.highlights.count, 1)
        XCTAssertEqual(renderer.last?.scene.captions.count, 1)
        let groups = await presenter.groups
        XCTAssertEqual(groups.map(\.id), ["o1"])

        let renders = renderer.states.get().count
        await presenter.setActivity(.acting)
        XCTAssertEqual(renderer.states.get().count, renders, "identical states are not re-rendered")

        await presenter.clear(overlayId: "o1")
        XCTAssertEqual(renderer.last?.scene.isEmpty, true)
        XCTAssertEqual(renderer.last?.border, .acting)

        await presenter.shutdown()
        XCTAssertEqual(renderer.last, OverlayRenderState())
        XCTAssertTrue(renderer.last?.isEmpty ?? false)
    }

    func testTtlExpiryAndFollowingMovingAnchors() async {
        let renderer = FakeRenderer()
        let clock = ManualClock()
        let reader = FakeAccessibility()
        let presenter = TeachingOverlayPresenter(renderer: renderer, clock: clock, refreshIntervalMs: 50)
        await presenter.setResolver(AccessibilityAnchorResolver(reader: reader))
        await presenter.show(OverlayShowPayload(overlayId: "o1", items: [.highlight(anchor: .ref("e5"), shape: .box, label: nil)], ttlMs: 2000))
        XCTAssertEqual(renderer.last?.scene.highlights.first?.rect.x, 4)

        // The window moves: the refresh loop re-resolves the anchor.
        reader.tree.update { tree in
            tree = AXNode(ref: "e1", role: "AXWindow", frame: ScreenRect(x: 0, y: 0, w: 800, h: 600), children: [
                AXNode(ref: "e5", role: "AXButton", label: "Send", frame: ScreenRect(x: 300, y: 40, w: 40, h: 28)),
            ])
        }
        await eventually { renderer.last?.scene.highlights.first?.rect.x == 294 }

        clock.advance(2500)
        await eventually { renderer.last?.scene.isEmpty == true }
        let groups = await presenter.groups
        XCTAssertTrue(groups.isEmpty)
        await presenter.shutdown()
    }
}
