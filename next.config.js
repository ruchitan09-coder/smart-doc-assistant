/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // These packages load native binaries / worker files from their own
    // folders at runtime, so they must NOT be bundled by webpack.
    // tesseract.js in particular starts its OCR worker from a file path
    // inside node_modules; when bundled, that path is wrong and OCR never
    // finishes (the document stays "Processing" forever).
    serverComponentsExternalPackages: ["@xenova/transformers", "pdf-parse", "tesseract.js"],
  },
};

module.exports = nextConfig;
