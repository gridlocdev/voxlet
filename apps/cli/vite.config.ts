import { defineConfig } from 'vite';

// The CLI is bundled into one file, out/main.js, with the workspace packages it uses inside it. Node's own modules
// stay imports.
export default defineConfig({
  build: {
    ssr: 'src/main.ts',
    outDir: 'out',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: { output: { format: 'es', entryFileNames: 'main.js' } },
  },
  ssr: { noExternal: true },
});
