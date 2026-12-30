import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test",
  fullyParallel: true,
  use: { channel: "chrome", launchOptions: { args: ["--no-sandbox"] } },
});
