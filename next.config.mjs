/** @type {import('next').NextConfig} */
const nextConfig = {
  // "standalone" output is used by the Dockerfile (Cloud Run). Vercel ignores it.
  output: process.env.VERCEL ? undefined : "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
