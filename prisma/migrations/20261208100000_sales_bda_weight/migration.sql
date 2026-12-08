CREATE TABLE `SalesBdaWeight` (
  `employeeId` VARCHAR(191) NOT NULL,
  `weight` DOUBLE NOT NULL DEFAULT 1,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`employeeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
