import { defineConfig } from 'vite';

export default defineConfig({
  // manifold-3d loads its .wasm itself; pre-bundling would break the path.
  optimizeDeps: { exclude: ['manifold-3d'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
