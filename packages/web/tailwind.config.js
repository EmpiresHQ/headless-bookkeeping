/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Semantic tokens (spec 2026-07-08-spa-ux-redesign-design.md).
        // Quiet white/neutral-gray/blue working surface (accountant UI
        // rollout, packet 01). Dark theme later = swap these values; never
        // hardcode hex in components.
        bg: '#F6F7F9', // page
        surface: '#FFFFFF', // working surfaces, cards, sheets
        nav: '#FAFBFC', // desktop sidebar rail
        ink: { DEFAULT: '#232833', 2: '#6B7484', 3: '#7A8492' },
        line: '#E6E9EF',
        accent: { DEFAULT: '#3765DF', deep: '#2547A8' },
        signal: '#C3D3FF', // brand-mark and soft-CTA wash, never a status color
        ok: { DEFAULT: '#2F6B52', bg: '#E9F2ED' },
        warn: { DEFAULT: '#8A5A00', bg: '#FBF1DC', deep: '#6D4A05' },
        err: { DEFAULT: '#A83A2C', bg: '#FBEAE7' },
        alert: '#C2410C',
        // Promoted one-offs (Plan 06 Task 2 — previously sanctioned inline):
        tint: '#EEF3FF', // accent-tinted wash: accent chips, active nav, icon tiles
        fill: '#F1F3F7', // neutral control fill: secondary buttons, search field
        track: '#EDF0F4', // segmented-control track
        chevron: '#C3C9D4', // disclosure chevrons, checkbox borders
        handle: '#D6DAE2', // sheet drag handle
      },
    },
  },
  plugins: [],
};
