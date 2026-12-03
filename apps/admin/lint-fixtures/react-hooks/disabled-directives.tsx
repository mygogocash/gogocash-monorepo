import { useEffect, useState } from "react";

/**
 * The two disable-comment forms admin's source uses. oxlint must stay quiet
 * on both: a rule under its ESLint name (react-hooks/set-state-in-effect is
 * oxlint's react/set-state-in-effect), and a Next rule oxlint does not have.
 */
export function DisabledDirectivesFixture() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fixture's subject
    setReady(true);
  }, []);

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- the fixture's subject */}
      <img alt="" src="/fixture.png" />
      <output>{ready ? "ready" : "waiting"}</output>
    </>
  );
}
