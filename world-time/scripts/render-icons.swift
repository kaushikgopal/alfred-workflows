#!/usr/bin/env swift
// Renders crisp macOS-style PNG icons for the World Time Alfred workflow.
// Usage: swift world-time/scripts/render-icons.swift

import AppKit
import CoreGraphics
import Foundation

let scriptURL = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
let workflowDir = scriptURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("workflow")
let iconsDir = workflowDir.appendingPathComponent("icons")

try FileManager.default.createDirectory(at: iconsDir, withIntermediateDirectories: true)

func renderPNG(size: Int, to url: URL, draw: (CGContext, CGFloat) -> Void) throws {
    let s = CGFloat(size)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        throw NSError(domain: "render-icons", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create CGContext"])
    }
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high
    draw(ctx, s)

    guard let cgImage = ctx.makeImage() else {
        throw NSError(domain: "render-icons", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to make CGImage"])
    }
    let rep = NSBitmapImageRep(cgImage: cgImage)
    guard let png = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "render-icons", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"])
    }
    try png.write(to: url)
}

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
    CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r / 255, g / 255, b / 255, a])!
}

func fillLinearGradient(
    _ ctx: CGContext,
    colors: [CGColor],
    locations: [CGFloat],
    start: CGPoint,
    end: CGPoint
) {
    let grad = CGGradient(
        colorsSpace: CGColorSpaceCreateDeviceRGB(),
        colors: colors as CFArray,
        locations: locations
    )!
    ctx.drawLinearGradient(grad, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
}

func drawSquircleBadge(_ ctx: CGContext, size s: CGFloat, colors: [CGColor]) {
    let pad = s * 0.055
    let rect = CGRect(x: pad, y: pad, width: s - pad * 2, height: s - pad * 2)
    let radius = rect.width * 0.225
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let locs: [CGFloat] = colors.count == 3 ? [0.0, 0.52, 1.0] : [0.0, 1.0]
    fillLinearGradient(ctx, colors: colors, locations: locs, start: CGPoint(x: 0, y: s), end: CGPoint(x: s, y: 0))

    // Subtle top highlight
    let highlight = CGGradient(
        colorsSpace: CGColorSpaceCreateDeviceRGB(),
        colors: [color(255, 255, 255, 0.18), color(255, 255, 255, 0.0)] as CFArray,
        locations: [0.0, 0.45]
    )!
    ctx.drawLinearGradient(highlight, start: CGPoint(x: s / 2, y: s), end: CGPoint(x: s / 2, y: s * 0.45), options: [])
    ctx.restoreGState()

    // Crisp hairline border
    ctx.saveGState()
    ctx.addPath(path)
    ctx.setStrokeColor(color(255, 255, 255, 0.16))
    ctx.setLineWidth(s * 0.012)
    ctx.strokePath()
    ctx.restoreGState()
}

func drawCircleBadge(_ ctx: CGContext, size s: CGFloat, colors: [CGColor], vertical: Bool = false) {
    let pad = s * 0.08
    let rect = CGRect(x: pad, y: pad, width: s - pad * 2, height: s - pad * 2)
    let path = CGPath(ellipseIn: rect, transform: nil)

    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let locs: [CGFloat] = colors.count == 3 ? [0.0, 0.55, 1.0] : [0.0, 1.0]
    let start = vertical ? CGPoint(x: s / 2, y: s) : CGPoint(x: 0, y: s)
    let end = vertical ? CGPoint(x: s / 2, y: 0) : CGPoint(x: s, y: 0)
    fillLinearGradient(ctx, colors: colors, locations: locs, start: start, end: end)
    ctx.restoreGState()

    ctx.saveGState()
    ctx.addPath(path)
    ctx.setStrokeColor(color(255, 255, 255, 0.22))
    ctx.setLineWidth(s * 0.02)
    ctx.strokePath()
    ctx.restoreGState()
}

func drawSFSymbol(_ ctx: CGContext, size s: CGFloat, symbolName: String, paletteColors: [NSColor], pointSize: CGFloat = 52) {
    let baseConfig = NSImage.SymbolConfiguration(pointSize: pointSize, weight: .semibold)
    let colorConfig = NSImage.SymbolConfiguration(paletteColors: paletteColors)
    let config = baseConfig.applying(colorConfig)
    guard let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: nil)?.withSymbolConfiguration(config) else {
        return
    }
    let imgSize = img.size
    let maxDim = s * 0.56
    let scale = min(maxDim / max(imgSize.width, 1), maxDim / max(imgSize.height, 1))
    let w = imgSize.width * scale
    let h = imgSize.height * scale
    let rect = CGRect(x: (s - w) / 2, y: (s - h) / 2, width: w, height: h)

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
    img.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
}

// 1. Main Workflow Icon (256x256): Globe + World Clock
try renderPNG(size: 256, to: workflowDir.appendingPathComponent("icon.png")) { ctx, s in
    drawSquircleBadge(ctx, size: s, colors: [
        color(15, 23, 42),   // slate-900
        color(29, 78, 216),  // blue-700
        color(14, 165, 233), // sky-500
    ])

    let cx = s / 2
    let cy = s / 2
    let r = s * 0.34

    // Subtle glowing backdrop behind globe
    let glow = CGGradient(
        colorsSpace: CGColorSpaceCreateDeviceRGB(),
        colors: [color(56, 189, 248, 0.25), color(56, 189, 248, 0.0)] as CFArray,
        locations: [0.0, 1.0]
    )!
    ctx.drawRadialGradient(glow, startCenter: CGPoint(x: cx, y: cy), startRadius: 0, endCenter: CGPoint(x: cx, y: cy), endRadius: r * 1.25, options: [])

    // Globe circle & subtle meridians/parallels
    ctx.saveGState()
    let globeRect = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)
    let globePath = CGPath(ellipseIn: globeRect, transform: nil)
    ctx.addPath(globePath)
    ctx.clip()

    ctx.setStrokeColor(color(186, 230, 253, 0.28))
    ctx.setLineWidth(s * 0.011)
    // Equator & latitudes
    for factor in [-0.46, 0.0, 0.46] as [CGFloat] {
        let y = cy + r * factor
        ctx.move(to: CGPoint(x: cx - r, y: y))
        ctx.addLine(to: CGPoint(x: cx + r, y: y))
    }
    ctx.strokePath()
    // Meridians (ellipses)
    for wFactor in [0.42, 0.78] as [CGFloat] {
        let mw = r * wFactor
        ctx.strokeEllipse(in: CGRect(x: cx - mw, y: cy - r, width: mw * 2, height: r * 2))
    }
    ctx.restoreGState()

    // Outer clock ring
    ctx.setStrokeColor(color(255, 255, 255, 0.90))
    ctx.setLineWidth(s * 0.028)
    ctx.strokeEllipse(in: globeRect)

    // 12 crisp clock ticks
    for i in 0..<12 {
        let angle = CGFloat(i) * (.pi / 6.0)
        let isMajor = (i % 3 == 0)
        let inner = r * (isMajor ? 0.80 : 0.86)
        let outer = r * 0.93
        ctx.setStrokeColor(color(255, 255, 255, isMajor ? 0.92 : 0.50))
        ctx.setLineWidth(s * (isMajor ? 0.016 : 0.010))
        ctx.setLineCap(.round)
        ctx.move(to: CGPoint(x: cx + cos(angle) * inner, y: cy + sin(angle) * inner))
        ctx.addLine(to: CGPoint(x: cx + cos(angle) * outer, y: cy + sin(angle) * outer))
        ctx.strokePath()
    }

    // Clock hands (10:10 aesthetic)
    ctx.setLineCap(.round)
    // Hour hand (~10 o'clock = 150 deg)
    let hourAngle: CGFloat = 148 * .pi / 180
    ctx.setStrokeColor(color(255, 255, 255, 0.98))
    ctx.setLineWidth(s * 0.036)
    ctx.move(to: CGPoint(x: cx, y: cy))
    ctx.addLine(to: CGPoint(x: cx + cos(hourAngle) * r * 0.48, y: cy + sin(hourAngle) * r * 0.48))
    ctx.strokePath()

    // Minute hand (~2 o'clock = 32 deg)
    let minAngle: CGFloat = 32 * .pi / 180
    ctx.setStrokeColor(color(255, 255, 255, 0.98))
    ctx.setLineWidth(s * 0.026)
    ctx.move(to: CGPoint(x: cx, y: cy))
    ctx.addLine(to: CGPoint(x: cx + cos(minAngle) * r * 0.68, y: cy + sin(minAngle) * r * 0.68))
    ctx.strokePath()

    // Warm amber accent second hand pointing to ~6:20
    let secAngle: CGFloat = -70 * .pi / 180
    ctx.setStrokeColor(color(251, 191, 36, 0.98))
    ctx.setLineWidth(s * 0.014)
    ctx.move(to: CGPoint(x: cx - cos(secAngle) * r * 0.14, y: cy - sin(secAngle) * r * 0.14))
    ctx.addLine(to: CGPoint(x: cx + cos(secAngle) * r * 0.72, y: cy + sin(secAngle) * r * 0.72))
    ctx.strokePath()

    // Center hub
    let hubR = s * 0.036
    ctx.setFillColor(color(251, 191, 36, 1.0))
    ctx.fillEllipse(in: CGRect(x: cx - hubR, y: cy - hubR, width: hubR * 2, height: hubR * 2))
    let innerHubR = s * 0.016
    ctx.setFillColor(color(15, 23, 42, 1.0))
    ctx.fillEllipse(in: CGRect(x: cx - innerHubR, y: cy - innerHubR, width: innerHubR * 2, height: innerHubR * 2))
}

// 2. Morning / Dawn icon (SF Symbol: sunrise.fill)
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("dawn.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(56, 189, 248), color(251, 146, 60)], vertical: true)
    drawSFSymbol(ctx, size: s, symbolName: "sunrise.fill", paletteColors: [.white, NSColor(calibratedRed: 1, green: 0.94, blue: 0.65, alpha: 1)])
}

// 3. Noon / Midday icon (SF Symbol: sun.max.fill)
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("day.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(56, 189, 248), color(14, 165, 233)])
    drawSFSymbol(ctx, size: s, symbolName: "sun.max.fill", paletteColors: [NSColor(calibratedRed: 1, green: 0.95, blue: 0.54, alpha: 1)])
}

// 4. Afternoon icon (SF Symbol: sun.haze.fill)
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("afternoon.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(245, 158, 11), color(217, 119, 6)], vertical: true)
    drawSFSymbol(ctx, size: s, symbolName: "sun.haze.fill", paletteColors: [.white, NSColor(calibratedRed: 1, green: 0.96, blue: 0.7, alpha: 1)])
}

// 5. Evening / Dusk icon (SF Symbol: sunset.fill)
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("dusk.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(49, 46, 129), color(147, 51, 234), color(234, 88, 12)], vertical: true)
    drawSFSymbol(ctx, size: s, symbolName: "sunset.fill", paletteColors: [.white, NSColor(calibratedRed: 1, green: 0.78, blue: 0.45, alpha: 1)])
}

// 6. Night icon (SF Symbol: moon.stars.fill)
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("night.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(30, 41, 59), color(15, 23, 42)])
    drawSFSymbol(ctx, size: s, symbolName: "moon.stars.fill", paletteColors: [NSColor(calibratedRed: 0.9, green: 0.93, blue: 0.98, alpha: 1), NSColor(calibratedRed: 0.99, green: 0.88, blue: 0.28, alpha: 1)])
}

// 6. Home icon
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("home.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(16, 185, 129), color(5, 150, 105)])
    ctx.setStrokeColor(color(255, 255, 255))
    ctx.setFillColor(color(255, 255, 255))
    ctx.setLineWidth(s * 0.06)
    ctx.setLineJoin(.round)
    ctx.setLineCap(.round)
    // Roof
    ctx.move(to: CGPoint(x: s * 0.27, y: s * 0.52))
    ctx.addLine(to: CGPoint(x: s * 0.50, y: s * 0.72))
    ctx.addLine(to: CGPoint(x: s * 0.73, y: s * 0.52))
    ctx.strokePath()
    // House body
    let body = CGRect(x: s * 0.34, y: s * 0.30, width: s * 0.32, height: s * 0.23)
    ctx.fill(body)
}

// 7. Convert icon
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("convert.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(99, 102, 241), color(79, 70, 229)])
    ctx.setStrokeColor(color(255, 255, 255))
    ctx.setLineWidth(s * 0.065)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    // Right arrow
    ctx.move(to: CGPoint(x: s * 0.28, y: s * 0.50))
    ctx.addLine(to: CGPoint(x: s * 0.72, y: s * 0.50))
    ctx.move(to: CGPoint(x: s * 0.56, y: s * 0.66))
    ctx.addLine(to: CGPoint(x: s * 0.72, y: s * 0.50))
    ctx.addLine(to: CGPoint(x: s * 0.56, y: s * 0.34))
    ctx.strokePath()
}

// 8. Diff icon
try renderPNG(size: 128, to: iconsDir.appendingPathComponent("diff.png")) { ctx, s in
    drawCircleBadge(ctx, size: s, colors: [color(14, 116, 144), color(21, 94, 117)])
    ctx.setStrokeColor(color(255, 255, 255))
    ctx.setLineWidth(s * 0.065)
    ctx.setLineCap(.round)
    // Plus on top
    ctx.move(to: CGPoint(x: s * 0.36, y: s * 0.60))
    ctx.addLine(to: CGPoint(x: s * 0.64, y: s * 0.60))
    ctx.move(to: CGPoint(x: s * 0.50, y: s * 0.46))
    ctx.addLine(to: CGPoint(x: s * 0.50, y: s * 0.74))
    // Minus on bottom
    ctx.move(to: CGPoint(x: s * 0.36, y: s * 0.33))
    ctx.addLine(to: CGPoint(x: s * 0.64, y: s * 0.33))
    ctx.strokePath()
}

print("Rendered icons to \(workflowDir.path)")
