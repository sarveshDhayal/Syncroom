import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@syncroom/shared'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
