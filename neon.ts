import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: false,
  functions: {
    api: {
      name: "lost-and-found-api",
      source: "functions/api.ts",
      env: {
        JWT_SECRET: { value: process.env.JWT_SECRET, required: true },
      },
    },
  },
  branch: (branch) => {
    if (branch.isDefault) {
      return {};
    }
    if (!branch.exists) {
      return { ttl: "7d" };
    }
    return {};
  },
});
