-- V2.12: auditable investment case snapshots (assumptions + deterministic result).
CREATE TABLE "InvestmentCase" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "cityKey" TEXT NOT NULL,
    "ownerKey" TEXT,
    "title" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL DEFAULT 'investment_v1',
    "assumptions" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "assumptionsHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvestmentCase_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InvestmentCase_candidateId_idx" ON "InvestmentCase"("candidateId");
CREATE INDEX "InvestmentCase_cityKey_createdAt_idx" ON "InvestmentCase"("cityKey", "createdAt");
CREATE INDEX "InvestmentCase_ownerKey_idx" ON "InvestmentCase"("ownerKey");
