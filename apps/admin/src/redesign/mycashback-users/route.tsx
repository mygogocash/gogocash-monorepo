"use client";

import { Suspense } from "react";

import StateBlock from "../ui/StateBlock";
import MyCashbackUsersPage from "./MyCashbackUsersPage";

/**
 * Tab 24, MyCashback users (#4210): `/users/mycashback` with the
 * `mycashback-users` design-mix piece on. The page reads `?search=` from the
 * address, so it waits in a Suspense boundary, as today's table does.
 */
export default function MyCashbackUsersRoute() {
  return (
    <Suspense
      fallback={
        <StateBlock
          variant="loading"
          shape="rows"
          label="Loading MyCashback accounts"
        />
      }
    >
      <MyCashbackUsersPage />
    </Suspense>
  );
}
