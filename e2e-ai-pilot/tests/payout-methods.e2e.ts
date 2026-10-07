import { expect } from "e2e";
import { test } from "@e2e-dev/web";

test(
  "P1 payout methods: Add Methods opens the PromptPay form",
  { session: "customer", timeout: 180_000 },
  async ({ app, agent, screen }) => {
    await app.open("/method");
    await expect(screen.getByText("My withdrawal methods")).toBeVisible();
    await expect(screen.getByText("Kasikorn Bank")).toBeVisible();

    await agent.act(
      "Tap Add Methods. Stay on the create-method form. Do not save, submit, or edit the existing Kasikorn Bank method.",
    );

    await expect(screen.getByText("PromptPay")).toBeVisible();
  },
);
