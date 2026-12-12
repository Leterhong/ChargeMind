/**
 * 打印行政区划条数（供 docker-entrypoint.sh 判断是否需要首次导入）。
 * 输出：纯数字，失败时退出码非 0。
 */
import { prisma } from "@/lib/prisma";

async function main() {
  const n = await prisma.administrativeRegion.count();
  process.stdout.write(String(n));
}

void main()
  .catch(() => {
    process.stdout.write("0");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
