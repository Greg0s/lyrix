/** A text file imported by the Worker: wrangler's default rule for .txt gives it as a string (vitest.config.ts does in the tests). */
declare module "*.txt" {
  const text: string;
  export default text;
}
