/** @type {import('tailwindcss').Config} */
// "SPIT Navy" (approved UI concept, 2026-11-02): deep navy for the sidebar and sign-in,
// one blue for actions and the main chart series, orange only for "needs attention".
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
    "./public/index.html",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        navy: {
          DEFAULT: '#0B1B3F', // sidebar, sign-in, headings
          800: '#13285C',     // raised surfaces on navy
          700: '#1E3A8A',     // active item on navy
          300: '#8FA3CC',     // group labels on navy
          200: '#C7D2EC',     // body text on navy
        },
        ink: '#0F172A',
        muted: '#5B6478',     // secondary text, 6:1 on white
        line: '#E2E8F0',
        page: '#F5F7FB',
        attention: {
          50: '#FFF7ED',
          100: '#FFEDD5',
          200: '#FED7AA',
          600: '#C2410C',
          800: '#9A3412',
        },
        // Older names, kept so existing pages pick up the new palette.
        accent: {
          50: '#EFF4FF',
          100: '#DBEAFE',
          200: '#BFDBFE',
          500: '#3B82F6',
          600: '#2563EB',
          700: '#1D4ED8',
        },
        sidebar: {
          bg: '#0B1B3F',
          hover: '#13285C',
          active: '#1E3A8A',
          text: '#C7D2EC',
          heading: '#FFFFFF',
        },
        surface: {
          page: '#F5F7FB',
          card: '#FFFFFF',
          border: '#E2E8F0',
        },
      },
      borderRadius: {
        card: '14px',
      },
      fontSize: {
        'page-title': ['1.625rem', { lineHeight: '1.25', fontWeight: '800' }],
        'section-title': ['1.0625rem', { lineHeight: '1.4', fontWeight: '700' }],
        'body': ['0.9375rem', { lineHeight: '1.6' }],
        'label': ['0.8125rem', { lineHeight: '1.5' }],
      },
      spacing: {
        '18': '4.5rem',
        '22': '5.5rem',
      },
    },
  },
  plugins: [],
}
