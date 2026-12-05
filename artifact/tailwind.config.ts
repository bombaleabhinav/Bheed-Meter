// Tailwind config for the static demo build: the app's config plus the artifact sources.
// (Used by scripts/build-artifact.mjs; content paths are relative to the project root.)
import type { Config } from "tailwindcss";
import base from "../tailwind.config";

const config: Config = {
  ...base,
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./artifact/**/*.{ts,tsx}"],
};
export default config;
