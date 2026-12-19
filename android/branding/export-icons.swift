// macOS, no third-party dependencies. Run from repository root:
// swift android/branding/export-icons.swift
import AppKit
import CoreText

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let branding = root.appendingPathComponent("android/branding")
let fontURL = branding.appendingPathComponent("NotoSansTelugu.ttf")
CTFontManagerRegisterFontsForURL(fontURL as CFURL, .process, nil)
let base = CTFontCreateWithName("NotoSansTelugu-Regular" as CFString, 355, nil)
precondition((CTFontCopyPostScriptName(base) as String).hasPrefix("NotoSansTelugu"), "Bundled Telugu font did not load")
let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontVariationAttribute: [NSNumber(value: 2003265652): NSNumber(value: 800)]] as CFDictionary)
let font = CTFontCreateCopyWithAttributes(base, 355, nil, descriptor)
let text = NSAttributedString(string: "చి", attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
let line = CTLineCreateWithAttributedString(text)
let mark = CGMutablePath()
for run in CTLineGetGlyphRuns(line) as! [CTRun] {
    let count = CTRunGetGlyphCount(run)
    var glyphs = [CGGlyph](repeating: 0, count: count)
    var positions = [CGPoint](repeating: .zero, count: count)
    CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &glyphs)
    CTRunGetPositions(run, CFRange(location: 0, length: 0), &positions)
    let runFont = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
    for i in 0..<count {
        guard let path = CTFontCreatePathForGlyph(runFont, glyphs[i], nil) else { fatalError("Missing Telugu glyph") }
        let offset = CGAffineTransform(translationX: positions[i].x, y: positions[i].y)
        mark.addPath(path, transform: offset)
    }
}
let bounds = mark.boundingBoxOfPath
let scale = 0.74 * 512 / max(bounds.width, bounds.height)
var transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
    tx: 256 - bounds.midX * scale, ty: 256 - bounds.midY * scale)
let path = mark.copy(using: &transform)!
let paper = CGColor(red: 247/255, green: 247/255, blue: 245/255, alpha: 1)
let ink = CGColor(red: 5/255, green: 7/255, blue: 10/255, alpha: 1)
func drawMark(_ ctx: CGContext, rect: CGRect, edged: Bool) {
    ctx.saveGState(); ctx.translateBy(x: rect.minX, y: rect.minY)
    ctx.scaleBy(x: rect.width / 512, y: rect.height / 512)
    if edged { ctx.addPath(path); ctx.setStrokeColor(ink); ctx.setLineWidth(8); ctx.setLineJoin(.round); ctx.strokePath() }
    ctx.addPath(path); ctx.setFillColor(paper); ctx.fillPath(); ctx.restoreGState()
}
func writePNG(_ url: URL, width: Int, height: Int, draw: (CGContext) -> Void) {
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setAllowsAntialiasing(true); draw(ctx)
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    try! rep.representation(using: .png, properties: [:])!.write(to: url)
}
for (density, px) in [("mdpi",48),("hdpi",72),("xhdpi",96),("xxhdpi",144),("xxxhdpi",192)] {
    let url = root.appendingPathComponent("android/app/src/main/res/mipmap-\(density)/ic_launcher.png")
    writePNG(url, width: px, height: px) { drawMark($0, rect: CGRect(x: 0, y: 0, width: px, height: px), edged: true) }
}
// Freeze the shaped glyph as paths: no font fallback when previewed elsewhere.
var data = ""
func n(_ v: CGFloat) -> String { String(format: "%.3f", Double(v)) }
path.applyWithBlock { pointer in
    let e = pointer.pointee; let p = e.points
    switch e.type {
    case .moveToPoint: data += "M\(n(p[0].x)) \(n(p[0].y))"
    case .addLineToPoint: data += "L\(n(p[0].x)) \(n(p[0].y))"
    case .addQuadCurveToPoint: data += "Q\(n(p[0].x)) \(n(p[0].y)) \(n(p[1].x)) \(n(p[1].y))"
    case .addCurveToPoint: data += "C\(n(p[0].x)) \(n(p[0].y)) \(n(p[1].x)) \(n(p[1].y)) \(n(p[2].x)) \(n(p[2].y))"
    case .closeSubpath: data += "Z"
    @unknown default: fatalError("Unknown path element")
    }
}
try! "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><path transform=\"translate(0 512) scale(1 -1)\" d=\"\(data)\" fill=\"#f7f7f5\" stroke=\"#05070a\" stroke-width=\"8\" stroke-linejoin=\"round\" paint-order=\"stroke fill\"/></svg>\n".write(to: branding.appendingPathComponent("launcher.svg"), atomically: true, encoding: .utf8)
writePNG(branding.appendingPathComponent("preview.png"), width: 1200, height: 660) { ctx in
    ctx.setFillColor(CGColor(gray: 0.07, alpha: 1)); ctx.fill(CGRect(x: 0,y: 0,width: 1200,height: 660))
    func label(_ text: String, _ x: CGFloat, _ y: CGFloat, size: CGFloat = 20) {
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: size, weight: .medium), .foregroundColor: NSColor.white]
        let l = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
        ctx.textPosition = CGPoint(x:x,y:y); CTLineDraw(l,ctx)
    }
    label("CHITRAM  /  transparent launcher artwork", 40, 610, size: 28)
    label("Fire TV approximation — Amazon controls the gray tile", 40, 565)
    for (i, edged) in [false,true].enumerated() {
        let x = CGFloat(40 + i * 380)
        ctx.setFillColor(CGColor(gray: 0.31, alpha: 1)); ctx.fill(CGRect(x:x,y:340,width:340,height:191))
        drawMark(ctx, rect:CGRect(x:x+74.5,y:340,width:191,height:191),edged:edged)
        label(edged ? "Proposed: transparent + contrast edge" : "Transparent white only", x, 305, size:17)
    }
    label("Same proposed icon on phone backgrounds", 40, 250)
    for (i, gray) in [CGFloat(0.97),CGFloat(0.55),CGFloat(0.12)].enumerated() {
        let x = CGFloat(40 + i * 240)
        ctx.setFillColor(CGColor(gray:gray,alpha:1)); ctx.fill(CGRect(x:x,y:45,width:200,height:170))
        drawMark(ctx,rect:CGRect(x:x+20,y:50,width:160,height:160),edged:true)
    }
    label("One universal APK", 830, 480, size: 25)
    label("Original Telugu monogram", 830, 435, size: 18)
    label("Transparent canvas", 830, 400, size: 18)
    label("No borrowed Amazon artwork", 830, 365, size: 18)
    label("Preview only — not installed", 830, 115, size: 18)
}
// API26+ launchers use an adaptive icon; FireOS6/API25 retains the PNG above.
let resources = root.appendingPathComponent("android/app/src/main/res")
try! FileManager.default.createDirectory(at: resources.appendingPathComponent("mipmap-anydpi-v26"), withIntermediateDirectories: true)
try! """
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/chitram_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>

""".write(to: resources.appendingPathComponent("mipmap-anydpi-v26/ic_launcher.xml"), atomically: true, encoding: .utf8)
try! """
<?xml version="1.0" encoding="utf-8"?>
<resources><color name="chitram_launcher_background">#05070a</color></resources>

""".write(to: resources.appendingPathComponent("values/launcher_colors.xml"), atomically: true, encoding: .utf8)
try! """
<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="512" android:viewportHeight="512">
    <group android:pivotX="256" android:pivotY="256" android:scaleX="0.67" android:scaleY="0.67">
        <group android:translateY="512" android:scaleY="-1">
            <path android:fillColor="#f7f7f5" android:pathData="\(data)" />
        </group>
    </group>
</vector>

""".write(to: resources.appendingPathComponent("drawable/ic_launcher_foreground.xml"), atomically: true, encoding: .utf8)
print("Exported legacy TV PNGs, adaptive phone resources, vector source, and preview. No APK or device commands run.")
