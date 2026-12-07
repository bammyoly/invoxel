-- CreateTable
CREATE TABLE "OAuthCredential" (
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "issuedAt" BIGINT NOT NULL,
    "expiresAt" BIGINT,

    CONSTRAINT "OAuthCredential_pkey" PRIMARY KEY ("kind","key")
);

-- CreateIndex
CREATE INDEX "OAuthCredential_kind_idx" ON "OAuthCredential"("kind");

-- CreateIndex
CREATE INDEX "OAuthCredential_expiresAt_idx" ON "OAuthCredential"("expiresAt");
