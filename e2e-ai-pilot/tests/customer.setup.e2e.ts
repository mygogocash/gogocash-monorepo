import { test } from "@e2e-dev/web";
import { installSeededCustomerSession } from "../helpers/customer-seed";

test.setup(
  "seeded customer jwt",
  { sessions: ["customer"] },
  async ({ app, browser, session }) => {
    await installSeededCustomerSession(browser);
    await app.open("/");
    await session.save("customer");
  },
);
