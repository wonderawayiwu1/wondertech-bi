import { defineConfig } from 'vitest/config';

// One Vitest run for the monorepo; each package is its own project.
export default defineConfig({
  test: {
    projects: ['apps/api', 'apps/web']
  }
});
