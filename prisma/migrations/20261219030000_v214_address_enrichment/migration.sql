-- V2.14：用高德逆地理编码补全地址，保留原始 source/rawPayload。
ALTER TABLE "Poi" ADD COLUMN "address" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "address" TEXT;
