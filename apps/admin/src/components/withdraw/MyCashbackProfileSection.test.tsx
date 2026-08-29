// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MyCashbackProfileSection from "./MyCashbackProfileSection";
import type { MyCashbackResponse } from "@/types/user";
import { formatPhoneDisplay } from "@/utils/helper";

describe("MyCashbackProfileSection", () => {
  it("shows the stored MyCashback email and phone so operators can copy them into Link", () => {
    render(
      <MyCashbackProfileSection
        loading={false}
        error={false}
        user={
          {
            email: "mcb_2@example.com",
            phoneNumber: "+66910000001",
            firstName: "Bob",
            lastName: "Johnson",
            buyerId: "b_2",
            publisherId: "p_2",
          } as MyCashbackResponse
        }
      />,
    );
    expect(screen.getByText("mcb_2@example.com")).toBeInTheDocument();
    expect(
      screen.getByText(formatPhoneDisplay("+66910000001")),
    ).toBeInTheDocument();
  });
});
