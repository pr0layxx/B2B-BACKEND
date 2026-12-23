-- DropForeignKey
ALTER TABLE `Invoice` DROP FOREIGN KEY `Invoice_orderId_fkey`;

-- DropIndex
DROP INDEX `Invoice_orderId_type_key` ON `Invoice`;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `lastTotpStep` BIGINT NULL;

-- AlterTable
ALTER TABLE `Order` ADD COLUMN `advanceBps` INTEGER NOT NULL DEFAULT 10000,
    ADD COLUMN `cancelledAmount` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `Payment` ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `Refund` ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `Invoice` ADD COLUMN `issuanceKey` VARCHAR(191) NOT NULL DEFAULT 'initial';

-- AlterTable
ALTER TABLE `Media` ADD COLUMN `deletedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `BookingSlot` ADD COLUMN `durationMinutes` INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE `ArtworkRevision` ADD COLUMN `proofMediaId` VARCHAR(191) NULL,
    ADD COLUMN `reviewNotes` TEXT NULL;

-- AlterTable
ALTER TABLE `Quotation` ADD COLUMN `orderId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `QuotationRevision` ADD COLUMN `path` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `BookingLock` (
    `key` VARCHAR(191) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Promotion` (
    `id` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `minimum` INTEGER NOT NULL,
    `unitPrice` INTEGER NOT NULL,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,

    INDEX `Promotion_productId_active_startsAt_endsAt_idx`(`productId`, `active`, `startsAt`, `endsAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GuestCart` (
    `hash` VARCHAR(191) NOT NULL,
    `items` JSON NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GuestCart_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Cancellation` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `items` JSON NOT NULL,
    `amount` INTEGER NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Cancellation_orderId_createdAt_idx`(`orderId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Feedback` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `rating` INTEGER NOT NULL,
    `comment` TEXT NOT NULL,
    `displayName` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `featured` BOOLEAN NOT NULL DEFAULT false,
    `displayOrder` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Feedback_status_displayOrder_createdAt_idx`(`status`, `displayOrder`, `createdAt`),
    UNIQUE INDEX `Feedback_orderId_key`(`orderId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DeliveryLog` (
    `id` VARCHAR(191) NOT NULL,
    `jobId` VARCHAR(191) NULL,
    `template` VARCHAR(191) NOT NULL,
    `recipient` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `messageId` VARCHAR(191) NULL,
    `error` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `DeliveryLog_jobId_createdAt_idx`(`jobId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InvoiceSequence` (
    `scope` VARCHAR(191) NOT NULL,
    `next` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`scope`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Audit_requestId_idx` ON `Audit`(`requestId`);

-- CreateIndex
CREATE INDEX `Order_createdAt_status_idx` ON `Order`(`createdAt`, `status`);

-- CreateIndex
CREATE INDEX `Payment_provider_status_updatedAt_idx` ON `Payment`(`provider`, `status`, `updatedAt`);

-- CreateIndex
CREATE INDEX `Refund_status_updatedAt_idx` ON `Refund`(`status`, `updatedAt`);

-- CreateIndex
CREATE UNIQUE INDEX `Invoice_orderId_type_issuanceKey_key` ON `Invoice`(`orderId`, `type`, `issuanceKey`);

-- CreateIndex
CREATE INDEX `Media_deletedAt_createdAt_idx` ON `Media`(`deletedAt`, `createdAt`);

-- CreateIndex
CREATE UNIQUE INDEX `Quotation_orderId_key` ON `Quotation`(`orderId`);

-- AddForeignKey
ALTER TABLE `Invoice` ADD CONSTRAINT `Invoice_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quotation` ADD CONSTRAINT `Quotation_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Promotion` ADD CONSTRAINT `Promotion_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Cancellation` ADD CONSTRAINT `Cancellation_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Feedback` ADD CONSTRAINT `Feedback_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
