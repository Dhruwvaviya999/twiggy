import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';
/** Built to static files, which the NestJS server serves: one deployment, one URL. In dev, API calls go to NestJS on port 3000. */
const config: NextConfig = dev
  ? { rewrites: async () => [{ source: '/api/:path*', destination: 'http://127.0.0.1:3000/api/:path*' }] }
  : { output: 'export' };
export default config;
