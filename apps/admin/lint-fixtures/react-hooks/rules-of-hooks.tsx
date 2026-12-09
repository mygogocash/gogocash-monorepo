import { useState } from "react";

function readCount() {
  const [count] = useState(0);
  return count;
}

export function RulesOfHooksFixture() {
  return <output>{readCount()}</output>;
}
