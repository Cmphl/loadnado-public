# desktop/build — electron-builder resources

electron-builder's `buildResources` directory. Everything here is BUILD input, not app content:
it never reaches `www/` and is not listed in `build.files`.

## The app icon

`icon.ico` is a multi-resolution Windows icon holding 16, 24, 32, 48, 64, 128 and 256 px images.
`icon.png` (256 px) serves the mac and linux targets. Each target names its file explicitly in
`package.json` rather than relying on the convention, so the wiring is visible where the targets are.

Before this existed there was no icon anywhere in the repo, so the exe shipped with the one baked
into the prebuilt Electron binary — the Electron project's own logo. That is not a neutral
placeholder: it is the OpenJS Foundation's mark, it implies an association Loadnado does not have,
and every unbranded Electron app on the machine wears it, so the taskbar button could not be told
from any other.

## Two sizes of artwork, not one image scaled

`icon.svg` is the artwork for 48 px and up: five bands tapering to a touchdown line. `icon-small.svg`
is the same mark redrawn for 32 px and below — three bands, heavier, no touchdown line. This is not
duplication for its own sake. Scaled down, the five-band version collapses into a smear well before
16 px: the gaps fall below one pixel and the bands merge. A Windows taskbar and an Explorer list both
ask for 16 px, so that size has to be drawn, not derived.

## Regenerating

The `.ico` is assembled from PNGs rendered out of these two SVGs. To change the mark, edit the SVGs,
render each size (any rasteriser at 16/24/32/48/64/128/256, small artwork for the first three), then
pack them into an ICO — the format is a 6-byte header, one 16-byte directory entry per image, then
the PNG blobs end to end.

## The startup splash

`splash.bmp` is what the portable exe shows the instant it is double-clicked. The portable target
unpacks the whole Electron runtime into `%TEMP%` before the app can start — every launch, slowest on
the first — and electron-builder's unpacker does that SILENTLY unless `portable.splashImage` is set.
Users saw nothing for several seconds and launched it again. With the image set, NSIS's BgImage
plugin paints it at its native size, centred on the screen, before unpacking begins, and removes it
just before Electron starts; the app's own loading overlay follows within a fraction of a second.

It must be a plain BMP: 40-byte BITMAPINFOHEADER, 24 bits per pixel, uncompressed. BgImage reads it
with Win32 `LoadImage`, and a file it can't read fails SILENTLY — no splash, no error — so most image
editors' default output (V4/V5 headers, 32-bit with alpha) is exactly the wrong thing.
`test/accept-desktop-splash.mjs` checks the format, the size and the wiring.

To change it, edit `splash.svg`, render it to a PNG at 480×200 with device scale 1 (any rasteriser —
a browser screenshot works), then convert with the zero-dependency converter here:

    node desktop/build/png-to-bmp.mjs splash.png desktop/build/splash.bmp

Look at the result after a re-render: the text is drawn by whatever rasterised the SVG, so a machine
without a matching font changes the lettering. It is a still image — a BMP cannot animate, so the
words say it is starting rather than a spinner implying progress.
