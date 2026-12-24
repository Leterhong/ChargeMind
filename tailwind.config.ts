import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // 电策 · 电能地理图册：墨蓝为底、钴蓝为行动、信号青为状态
        primary: {
          DEFAULT: "#1f4bff",
          foreground: "#ffffff",
          soft: "#eaf0ff",
          deep: "#0a1834",
        },
        accent: {
          DEFAULT: "#00a889",
          soft: "#e1f6f0",
        },
        surface: {
          DEFAULT: "#ffffff",
          muted: "#f2f5f9",
          border: "#dfe7f1",
        },
        ink: {
          DEFAULT: "#0b1930",
          muted: "#5f6f87",
        },
        signal: {
          DEFAULT: "#c8f169",
          soft: "#f1fbd9",
        },
        rail: {
          DEFAULT: "#071426",
          soft: "#0c213d",
        },
        danger: "#cf443b",
        warning: "#b4740a",
      },
      boxShadow: {
        card: "0 1px 2px rgba(10,24,52,.03), 0 18px 40px -30px rgba(10,24,52,.28)",
        pop: "0 18px 44px -22px rgba(10,24,52,.28), 0 2px 8px rgba(10,24,52,.05)",
      },
      borderRadius: {
        card: "16px",
      },
    },
  },
  plugins: [],
};
export default config;
