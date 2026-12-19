# Chitram launcher artwork

Approved design (27 Nov 2026): warm-white Telugu **చి**, transparent canvas,
subtle charcoal contrast edge. One universal APK; no phone/TV flavors.
The dark edge keeps the white mark visible on light phone wallpapers without
adding an opaque square to Fire TV's gray tile.

`launcher.svg` freezes the shaped glyph as paths, avoiding runtime font fallback.
The bundled Noto Sans Telugu font is licensed under `OFL.txt`; it is a design
input outside the Android source set and is not bundled into the APK.
Typography follows `web/public/icon.svg` (weight 800). The glyph is optically
centered using its ink bounds, with a 74% maximum extent and an 8/512 contrast
stroke behind its fill. Web icons and the Android TV wide banner retain their
existing artwork.

To regenerate all five square PNG densities, the SVG and the comparison sheet,
run from the repository root on macOS:

```
swift android/branding/export-icons.swift
```

`preview.png` shows approximate launcher backgrounds, not a device screenshot.
Fire OS 6 forces sideloaded artwork into a square and adds its own gray tile.
Its Appstore cache repair is separate from the asset design; see the Fire TV
RCA and `android/install-apk.py`. A successful build cannot verify the TV tile.

Claude Code review was attempted on 27 Nov but was blocked by its individual
spend limit. This artwork has not received Claude review.

Build with `bash android/build-release.sh`. This never installs. The owner authorized installation on Fire TV on 27 Nov. Version 1.2.68 (81)
was installed and its pulled APK SHA-256 matched the signed archive. Duplicate
Amazon registration initially retained the old image. Recreating its launcher
record and restarting Fire TV resolved the icon according to the owner. Phone
installation and phone launcher verification remain pending. Future updates
should visually check both the apps grid and pinned home tile.

## Mobile launcher correction (1.2.70)

The OnePlus screenshot showed the transparent legacy glyph shrunk into a white
OEM launcher tile. API26+ now selects `mipmap-anydpi-v26/ic_launcher.xml`: dark
#05070a background, white foreground using the same frozen glyph paths, inset
inside the adaptive-icon safe area. API25 continues selecting the five legacy
transparent PNGs, including Fire OS6 on the AFTMM. Both are packaged in one APK;
there are no phone/TV flavors. The exporter regenerates both resource families.
The older preview sheet compares transparent legacy artwork and predates the
adaptive phone variant; it is not a screenshot of the modern phone launcher.
Resource tests guard the version qualifier, branding paths, background,
padding and the legacy bitmap/banner fallback.
