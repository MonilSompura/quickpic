/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        /*
         * Semantic palette. Every themed surface, text tone, and accent in the app
         * resolves to one of these two scales, so re-skinning SnapIt means editing
         * this block and nothing else. Before this, the UI mixed two competing
         * accents — `pink-*` in the camera/archive/circle screens and `indigo-*` in
         * auth and the profile menu — with `purple-*` as a gradient partner for
         * both, and Tailwind's blue-tinted `slate-*` for every surface and label.
         * That meant a colour change was a find-and-replace across nine files.
         *
         * The former `snap.*` block that lived here was dead config: no
         * `bg-snap-card` / `text-snap-accent` class was ever emitted anywhere in
         * the codebase, so none of those seven colours reached a pixel.
         *
         * Status hues are deliberately NOT themed. `amber-*` (warning),
         * `emerald-*` (success), and `red-*` (error/destructive) stay as Tailwind's
         * defaults, because those three have to read as warning/success/error on
         * sight regardless of the theme.
         *
         * Errors use `red-*` rather than `rose-*` specifically because the accent is
         * now pink: rose sits between red and pink, so a rose error banner next to a
         * pink button was two shades of the same idea. Red is unambiguously "this
         * went wrong".
         */

        /** Surfaces and text: pure neutral greys on a true black page. Zero hue, so
         *  the pink accent and the photos themselves carry all of the colour. Runs
         *  light (50) to dark (950) exactly like Tailwind's own greys, so
         *  `text-ink-300` is a label and `bg-ink-950` is the page. */
        ink: {
          50: '#F7F7F7',
          100: '#E8E8E8',
          200: '#CFCFCF',
          // 300 stays a step lighter than 400 (>= 1.5:1 between them). 400 is the
          // lowest tone allowed for text (>= 4.5:1 on the dark surfaces); 500 is
          // for icons, borders, and disabled states only (>= 3:1 non-text).
          300: '#BDBDBD',
          400: '#999999',
          500: '#7A7A7A',
          600: '#333333',
          700: '#232323',
          800: '#141414',
          900: '#0A0A0A',
          950: '#000000',
        },

        /** Primary accent: hot pink. Buttons, active nav, focus rings, spinners,
         *  and the leading stop of every gradient. */
        brand: {
          50: '#FFF0F7',
          100: '#FFDDED',
          200: '#FFB9D8',
          300: '#FF8FC0',
          400: '#FF63A8',
          500: '#FF2E8F',
          600: '#E8127A',
          700: '#BE0C63',
          800: '#980A50',
          900: '#7A0B43',
          950: '#450121',
        },

        /** Gradient partner for `brand`: a deeper magenta. Kept inside the pink
         *  family rather than introducing a third hue, so a gradient reads as pink
         *  with depth rather than as two competing colours. */
        blush: {
          50: '#FDF0FA',
          100: '#FBDDF5',
          200: '#F7BAEB',
          300: '#F18CDA',
          400: '#E75FC5',
          500: '#D6349F',
          600: '#B81E85',
          700: '#96166C',
          800: '#7A1458',
          900: '#63114A',
          950: '#3B0229',
        },
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'Helvetica',
          'Arial',
          'sans-serif',
          '"Apple Color Emoji"',
          '"Segoe UI Emoji"',
          '"Segoe UI Symbol"',
        ],
      },
      // Named shape and depth tokens. Card: `rounded-card shadow-card`;
      // Sheet/Modal: `rounded-sheet shadow-overlay`; Button: `rounded-pill`
      // (primary adds `shadow-glow`); inputs and IconButton: `rounded-control`.
      borderRadius: {
        control: '0.75rem',
        card: '1.5rem',
        sheet: '1.75rem',
        pill: '9999px',
      },
      boxShadow: {
        card: '0 8px 32px 0 rgb(0 0 0 / 0.37)',
        overlay: '0 24px 64px -12px rgb(0 0 0 / 0.6)',
        glow: '0 6px 20px -4px rgb(255 46 143 / 0.35)', // brand-500
      },
      animation: {
        'tab-in': 'tabIn 180ms cubic-bezier(0.2, 0, 0, 1)',
        'pulse-glow': 'pulseGlow 2s infinite',
        'pop-in': 'popIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        'shimmer': 'shimmer 2s linear infinite',
      },
      keyframes: {
        tabIn: {
          '0%': { opacity: '0', transform: 'translateY(4px)' },
          '100%': { opacity: '1', transform: 'none' },
        },
        pulseGlow: {
          // `brand-500` (#FF2E8F) at low alpha, tracking the palette above.
          '0%, 100%': { opacity: '1', filter: 'drop-shadow(0 0 15px rgba(255, 46, 143, 0.4))' },
          '50%': { opacity: '0.7', filter: 'drop-shadow(0 0 5px rgba(255, 46, 143, 0.1))' },
        },
        popIn: {
          '0%': { transform: 'scale(0.8)', opacity: '0' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        }
      }
    },
  },
  plugins: [],
}
