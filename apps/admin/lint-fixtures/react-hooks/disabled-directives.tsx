import { useEffect, useState } from "react";

/**
 * The two disable-comment forms admin's source uses. The first must silence
 * its finding: it names react-hooks/set-state-in-effect, ESLint's name for
 * oxlint's react/set-state-in-effect. The second names a Next rule, and the
 * nextjs plugin is off in .oxlintrc.json, so it silences nothing; oxlint must
 * only not report the comment itself.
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
