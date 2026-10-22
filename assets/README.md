# App icon and splash source images

Drop your artwork here and run one command — every Android density, the adaptive
icon, and the splash screens are generated for you.

## What to put here

| File | Size | Required | Notes |
|---|---|---|---|
| `icon.png` | 1024×1024 | yes | The app icon. Square, no rounded corners — Android applies the mask itself. |
| `splash.png` | 2732×2732 | optional | Launch screen. Keep the meaningful content in the middle ~40%, since the edges get cropped on most aspect ratios. |
| `splash-dark.png` | 2732×2732 | optional | Dark-mode launch screen. |

For a proper Android **adaptive icon** (the kind that animates and reshapes on the
launcher) supply these instead of `icon.png`:

| File | Size | Notes |
|---|---|---|
| `icon-foreground.png` | 1024×1024 | The symbol. Keep it inside the centre 66% — the outer third is cropped by every launcher mask. |
| `icon-background.png` | 1024×1024 | Flat colour or simple texture. No detail; it gets cropped. |

## Generating

```bash
npm run assets
```

That runs `@capacitor/assets`, which overwrites:

- `android/app/src/main/res/mipmap-*/ic_launcher*.png` — 5 densities × 3 variants
- `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher*.xml` — adaptive icon
- `android/app/src/main/res/drawable*/splash.png` — splash, all orientations and densities

Then rebuild so the new icons land in the APK:

```bash
npm run build:apk
```

Android caches launcher icons aggressively. If the old icon persists after
installing, that is the launcher, not the build — reboot the device or remove and
re-add the app to the home screen.

## The other two places a logo appears

`npm run assets` does **not** touch these:

1. **The browser tab icon** — an inline SVG `<link rel="icon">` in `index.html`.
   Replace the `href` with a path to your own file (put it in `public/` so Vite
   copies it verbatim).
2. **The in-app header mark** — the gradient camera glyph in `src/App.jsx`, drawn
   with a `lucide-react` `<Camera>` icon rather than an image. Swap that element for
   an `<img>` if you want your own mark inside the app.

## The app *name*

Separate from the icon, and in two files:

- `android/app/src/main/res/values/strings.xml` — `app_name` and
  `title_activity_main`, which is what shows under the icon on the home screen.
- `capacitor.config.json` — `appName`.

The `appId` (`com.snapit.widget`) is a different thing again and much more
invasive to change: it is the Java package, the Android `applicationId`, and the
Firebase Android app registration. Changing it after install requires a fresh
install rather than an update.
