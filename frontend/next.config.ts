import type { NextConfig } from 'next';

/** Конфигурация Next.js: standalone-сборка для Docker и общий пакет контрактов. */
const nextConfig: NextConfig = {
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  transpilePackages: ['@hlopushka/shared'],
};

export default nextConfig;
