-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "InvoiceKind" AS ENUM ('SINGLE', 'MULTI');

-- CreateEnum
CREATE TYPE "Rail" AS ENUM ('DIRECT', 'PERMIT', 'AUTHORIZATION');

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "creator" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "kind" "InvoiceKind" NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'PENDING',
    "title" TEXT NOT NULL,
    "memo" TEXT NOT NULL DEFAULT '',
    "itemCount" INTEGER NOT NULL DEFAULT 1,
    "paidItems" INTEGER NOT NULL DEFAULT 0,
    "totalAmount" TEXT NOT NULL,
    "paidAmount" TEXT NOT NULL DEFAULT '0',
    "dueAt" BIGINT,
    "createdAt" BIGINT NOT NULL,
    "createdAtBlock" BIGINT NOT NULL,
    "createdTxHash" TEXT NOT NULL,
    "paidAt" BIGINT,
    "paidTxHash" TEXT,
    "cancelledAt" BIGINT,
    "expiredAt" BIGINT,
    "indexedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceItem" (
    "id" SERIAL NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "itemIndex" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "paidBy" TEXT,
    "paidAt" BIGINT,
    "paidTxHash" TEXT,
    "rail" "Rail",

    CONSTRAINT "InvoiceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IndexerCursor" (
    "key" TEXT NOT NULL,
    "lastBlock" BIGINT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IndexerCursor_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "TelegramLink" (
    "wallet" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "username" TEXT,
    "firstName" TEXT,
    "linkedAt" BIGINT NOT NULL,
    "mutedUntil" BIGINT,
    "prefs" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("wallet")
);

-- CreateTable
CREATE TABLE "TelegramCode" (
    "code" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "expiresAt" BIGINT NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "usedAt" BIGINT,

    CONSTRAINT "TelegramCode_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "BurnerWallet" (
    "wallet" TEXT NOT NULL,
    "burnerAddress" TEXT NOT NULL,
    "encryptedKeyUser" TEXT NOT NULL,
    "encryptedKeyServer" TEXT,
    "automationEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "BurnerWallet_pkey" PRIMARY KEY ("wallet")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "label" TEXT,
    "maxAmountUsd" INTEGER NOT NULL DEFAULT 500,
    "dailyLimitUsd" INTEGER NOT NULL DEFAULT 2000,
    "usedTodayUsd" INTEGER NOT NULL DEFAULT 0,
    "usageResetAt" BIGINT NOT NULL,
    "lastUsedAt" BIGINT,
    "createdAt" BIGINT NOT NULL,
    "revokedAt" BIGINT,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentAction" (
    "id" SERIAL NOT NULL,
    "wallet" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "tool" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "invoiceId" TEXT,
    "amount" TEXT,
    "txHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Invoice_creator_idx" ON "Invoice"("creator");

-- CreateIndex
CREATE INDEX "Invoice_recipient_idx" ON "Invoice"("recipient");

-- CreateIndex
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");

-- CreateIndex
CREATE INDEX "Invoice_createdAt_idx" ON "Invoice"("createdAt");

-- CreateIndex
CREATE INDEX "Invoice_creator_createdAt_idx" ON "Invoice"("creator", "createdAt");

-- CreateIndex
CREATE INDEX "Invoice_recipient_createdAt_idx" ON "Invoice"("recipient", "createdAt");

-- CreateIndex
CREATE INDEX "InvoiceItem_invoiceId_idx" ON "InvoiceItem"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceItem_invoiceId_itemIndex_key" ON "InvoiceItem"("invoiceId", "itemIndex");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_chatId_key" ON "TelegramLink"("chatId");

-- CreateIndex
CREATE INDEX "TelegramLink_chatId_idx" ON "TelegramLink"("chatId");

-- CreateIndex
CREATE UNIQUE INDEX "BurnerWallet_burnerAddress_key" ON "BurnerWallet"("burnerAddress");

-- CreateIndex
CREATE INDEX "BurnerWallet_burnerAddress_idx" ON "BurnerWallet"("burnerAddress");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "ApiKey_wallet_idx" ON "ApiKey"("wallet");

-- CreateIndex
CREATE INDEX "ApiKey_keyHash_idx" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "AgentAction_wallet_createdAt_idx" ON "AgentAction"("wallet", "createdAt");

-- CreateIndex
CREATE INDEX "AgentAction_apiKeyId_idx" ON "AgentAction"("apiKeyId");

-- AddForeignKey
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_wallet_fkey" FOREIGN KEY ("wallet") REFERENCES "BurnerWallet"("wallet") ON DELETE CASCADE ON UPDATE CASCADE;
