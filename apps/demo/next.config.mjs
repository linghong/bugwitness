/** @type {import('next').NextConfig} */
const nextConfig = {
  // The SDK is consumed as TypeScript source from the workspace.
  transpilePackages: ["bugwitness"],
};

export default nextConfig;
