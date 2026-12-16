/**
 * 登录后跳转目标白名单校验。
 *
 * 仅允许站内绝对路径；拒绝协议相对 URL（//evil.example）、反斜杠变形、
 * 控制字符以及任何解析后 origin 不同的输入。
 */
export const DEFAULT_NEXT_PATH = "/dashboard";

export function safeNextPath(input: string | null | undefined, fallback: string = DEFAULT_NEXT_PATH): string {
  if (typeof input !== "string" || input.length === 0 || input.length > 2000) return fallback;
  if (!input.startsWith("/") || input.startsWith("//")) return fallback;
  if (input.includes("\\") || /[\u0000-\u001f\u007f]/.test(input)) return fallback;
  try {
    const parsed = new URL(input, "http://chargemind.invalid");
    if (parsed.origin !== "http://chargemind.invalid") return fallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
