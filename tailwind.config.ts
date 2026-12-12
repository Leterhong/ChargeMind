import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // 浅色专业 GIS 风格：科技蓝主色 / 浅灰白背景 / 青绿辅助
        primary: {
          DEFAULT: "#1668dc",
          foreground: "#ffffff",
          soft: "#e8f1fd",
          deep: "#0b3d6e",
        },
        accent: {
          DEFAULT: "#0e9f8a",
          soft: "#e2f5f1",
        },
        surface: {
          DEFAULT: "#ffffff",
          muted: "#f3f5f8",
          border: "#e3e8ef",
        },
        ink: {
          DEFAULT: "#1d2733",
          muted: "#6b7686",
        },
        danger: "#d64545",
        warning: "#c07f13",
      },
      boxShadow: {
        card: "0 2px 10px rgba(11,61,110,.07), 0 1px 3px rgba(11,61,110,.05)",
        pop: "0 6px 24px rgba(11,61,110,.14)",
      },
      borderRadius: {
        card: "12px",
      },
    },
  },
  plugins: [],
};
export default config;