import { expect } from "e2e";
import { test } from "@e2e-dev/web";

test(
  "P1 quests: open the seeded E2E Quest and see the shop task",
  { session: "customer", timeout: 180_000 },
  async ({ app, agent, screen }) => {
    await app.open("/quest");

    await agent.act(
      "If a list of quests is showing, open the quest titled E2E Quest. Stay on the quest. Do not withdraw and do not open admin.",
    );

    await expect(screen.getByText("E2E Quest")).toBeVisible();
    await expect(screen.getByText("Shop E2E brand")).toBeVisible();
  },
);
