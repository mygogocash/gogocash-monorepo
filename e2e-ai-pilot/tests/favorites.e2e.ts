import { expect } from "e2e";
import { test } from "@e2e-dev/web";

test(
  "P1 favorites: save the seeded E2E Test Brand",
  { session: "customer", timeout: 180_000 },
  async ({ app, agent, screen }) => {
    await app.open("/favorite");

    await agent.act(
      "If E2E Test Brand is already in the saved list, stop. Otherwise open Browse shops, find E2E Test Brand, tap its heart to save it, then go to /favorite.",
    );

    await app.open("/favorite");
    await expect(screen.getByText("E2E Test Brand")).toBeVisible();
  },
);
