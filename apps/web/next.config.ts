import type { NextConfig } from 'next';
import { existsSync } from 'node:fs';
if (existsSync('../../.env')) process.loadEnvFile('../../.env');
const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  experimental: process.env.EXAM_BUILD_CPUS === '1' ? { cpus: 1 } : {},
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'}/api/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
        ],
      },
    ];
  },
};
export default config;
