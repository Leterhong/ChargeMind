-- V2.3 采集任务：游标（断点续跑）
-- cursor 指向下一个待处理的分片单元（cells × categories 的稳定序），
-- 进程中断后可从 cursor 继续，已完成的单元不重做。
ALTER TABLE "CollectionTask" ADD COLUMN "cursor" INTEGER NOT NULL DEFAULT 0;
