import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

/**
 * 邮箱用户密码哈希（scrypt + 随机盐 + 恒定时间比较）。
 * 存储格式与 ADMIN_PASSWORD_HASH 兼容：scrypt:<saltHex>:<hashHex>。
 */
const KEY_LEN = 64;
const SALT_LEN = 16;

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashUserPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const derived = await scryptAsync(password, salt, KEY_LEN);
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

export async function verifyUserPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const saltHex = parts[1];
  const hashHex = parts[2];
  if (!saltHex || !hashHex) return false;
  let expected: Buffer;
  let derived: Buffer;
  try {
    expected = Buffer.from(hashHex, "hex");
    if (expected.length !== KEY_LEN) return false;
    derived = await scryptAsync(password, Buffer.from(saltHex, "hex"), KEY_LEN);
  } catch {
    return false;
  }
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/** 不存在的邮箱也执行一次等价 scrypt，降低时序侧信道暴露。 */
export const DUMMY_USER_PASSWORD_HASH = `scrypt:${"00".repeat(SALT_LEN)}:${"00".repeat(KEY_LEN)}`;
