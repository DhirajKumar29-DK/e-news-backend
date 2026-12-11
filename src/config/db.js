import { PrismaClient } from '@prisma/client';

const RETRYABLE_PRISMA_CODES = new Set(['P1001', 'P1002', 'P1017', 'P2024']);

function isTransientDbError(err) {
  if (!err) return false;
  if (err.code && RETRYABLE_PRISMA_CODES.has(err.code)) return true;
  const msg = String(err.message || '');
  return /Can't reach database server|Server has closed the connection|ECONNRESET|ETIMEDOUT|Connection lost|Timed out fetching a new connection/i.test(
    msg
  );
}

const basePrisma = new PrismaClient({
  log: ['error']
});

/**
 * Prisma Client extended with automatic transient network retry
 * so remote MySQL flickers auto-recover cleanly without dropping requests.
 */
export const prisma = basePrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ args, query }) {
        const retryDelaysMs = [300, 800];
        let lastErr;
        for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
          try {
            return await query(args);
          } catch (err) {
            lastErr = err;
            if (!isTransientDbError(err) || attempt === retryDelaysMs.length) {
              throw err;
            }
            await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
          }
        }
        throw lastErr;
      }
    }
  }
});

export const connectDB = async () => {
  try {
    await prisma.$connect();
    console.log('✅ MySQL Database connected successfully via Prisma ORM.');
  } catch (error) {
    console.error('❌ Database connection error:', error.message);
  }
};
