/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          canvas: '#070b11',
          panel: '#0b111b',
          elevated: '#101827',
          hover: '#131d2e',
          border: 'rgba(148, 163, 184, 0.14)',
        },
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      boxShadow: {
        shell: '0 24px 64px -20px rgba(2, 6, 23, 0.85), inset 0 1px 0 0 rgba(255, 255, 255, 0.04)',
        glow: '0 0 40px -12px rgba(56, 189, 248, 0.22)',
      },
    },
  },
  plugins: [],
};
