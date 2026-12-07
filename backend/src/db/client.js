import { PrismaClient } from '@prisma/client';

const log =
  process.env.NODE_ENV === 'production' ? ['warn', 'error'] : ['warn', 'error'];

/** Singleton — `node --watch` would otherwise open a new pool on every reload. */
const globalForPrisma = globalThis;

export const prisma = globalForPrisma.__invoxelPrisma ?? new PrismaClient({ log });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__invoxelPrisma = prisma;
}
