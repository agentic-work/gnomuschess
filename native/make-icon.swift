// Renders the 1024x1024 app icon: a glowing knight on a violet-to-gold tile.
//   swift native/make-icon.swift out.png
// scripts/build-app.sh downsamples this PNG into AppIcon.icns, so keep it square and 1024 px.
import AppKit

let size = 1024.0
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
let shape = NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185)
NSGradient(colors: [NSColor(red: 0.10, green: 0.05, blue: 0.20, alpha: 1),
                    NSColor(red: 0.30, green: 0.12, blue: 0.48, alpha: 1)])!
    .draw(in: shape, angle: -90)

// Checkerboard floor glow.
NSGraphicsContext.current?.saveGraphicsState()
shape.addClip()
for r in 0..<4 { for c in 0..<8 where (r + c) % 2 == 0 {
    NSColor(white: 1, alpha: 0.05).setFill()
    NSRect(x: 100 + Double(c) * 103, y: 100 + Double(r) * 103, width: 103, height: 103).fill()
} }
NSGradient(colors: [NSColor(red: 1, green: 0.78, blue: 0.36, alpha: 0.45), .clear])!
    .draw(fromCenter: NSPoint(x: 512, y: 300), radius: 0, toCenter: NSPoint(x: 512, y: 300), radius: 420, options: [])
NSGraphicsContext.current?.restoreGraphicsState()

// Knight glyph with a gold glow.
let glyph = "♞" as NSString
let shadow = NSShadow()
shadow.shadowColor = NSColor(red: 1, green: 0.78, blue: 0.36, alpha: 0.9)
shadow.shadowBlurRadius = 60
let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 640),
    .foregroundColor: NSColor(red: 0.97, green: 0.92, blue: 0.83, alpha: 1),
    .shadow: shadow,
]
let g = glyph.size(withAttributes: attrs)
glyph.draw(at: NSPoint(x: (size - g.width) / 2, y: (size - g.height) / 2 + 20), withAttributes: attrs)

NSColor(red: 1, green: 0.78, blue: 0.36, alpha: 0.6).setStroke()
shape.lineWidth = 10
shape.stroke()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
