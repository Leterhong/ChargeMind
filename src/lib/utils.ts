import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Dates are shown in China Standard Time on both the server and the browser.
// Using the runtime's local timezone here causes React hydration mismatches when
// the server runs in UTC and the visitor's browser runs in Asia/Shanghai.
const APP_TIME_ZONE = "Asia/Shanghai";
const DATE_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: APP_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function toDate(d: Date | string): Date {
  return typeof d === "string" ? new Date(d) : d;
}

export function formatDate(d: Date | string): string {
  return DATE_TIME_FORMAT.format(toDate(d));
}

export function formatDay(d: Date | string): string {
  return DATE_FORMAT.format(toDate(d));
}

export function formatTime(d: Date | string): string {
  return TIME_FORMAT.format(toDate(d));
}
