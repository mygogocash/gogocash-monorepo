"use client";

import { useState } from "react";

import { isUserInvalid } from "@/lib/userInvalidAria";

/**
 * The `:user-invalid` sync of the classic `InputField`, for a field drawn by
 * another part (the kit `FormField`, `AuthPasswordField`): once the admin
 * leaves a field the browser judges invalid, `invalid` turns on, and each
 * later edit is judged again, so a fixed value clears it. Never on first
 * paint. Pass `invalid` as the field's invalid state, which sets
 * `aria-invalid` and draws the danger border (#5807 review round 1, L2).
 */
export function useUserInvalid() {
  const [invalid, setInvalid] = useState(false);
  return {
    invalid,
    onBlur: (event: { currentTarget: Element }) =>
      setInvalid(isUserInvalid(event.currentTarget)),
    onChange: (event: { currentTarget: Element }) => {
      if (invalid) setInvalid(isUserInvalid(event.currentTarget));
    },
  };
}
