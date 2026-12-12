import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getServerEnv } from "@/lib/env";

/**
 * AES-256-GCM 加密用户模型密钥。
 * 存储格式：v1:<iv hex>:<tag hex>:<ciphertext hex>
 * 密钥来自 CONFIG_ENCRYPTION_KEY（环境变量），密文只存数据库，任何接口不回传。
 */
function keyBuffer(): Buffer {
  return Buffer.from(getServerEnv().CONFIG_ENCRYPTION_KEY, "hex");
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBuffer(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

export function decryptSecret(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("密钥存储格式不正确");
  const [, ivHex, tagHex, dataHex] = parts as [string, string, string, string];
  const decipher = createDecipheriv("aes-256-gcm", keyBuffer(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
}

/** 尾4位提示，仅供用户在列表中辨识密钥，不构成泄露。 */
export function keyHint(plain: string): string {
  return plain.length <= 4 ? "****" : `****${plain.slice(-4)}`;
}