/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        studio: {
          bg: "#0D0E12",
          panel: "#14161D",
          elevated: "#1C1F29",
          hover: "#252936",
          border: "#2A2E3D",
          accent: "#00D1FF",
          accentDim: "#0099BD",
          audio: "#22C55E",
          textTrack: "#F59E0B",
          danger: "#EF4444",
          text: "#E8ECF4",
          muted: "#8B93A7",
        },
      },
      fontFamily: {
        mono: ["JetBrains Mono", "SF Mono", "Menlo", "monospace"],
      },
    },
  },
  plugins: [],
};
