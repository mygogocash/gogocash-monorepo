/**
 * What an auth route shows while its form reads the link (the Suspense
 * fallback of the classic sign-in, forgot password, reset password and
 * accept invite routes), on the ggc page the shared auth layout paints
 * (#5705, #5807 review round 1).
 */
export default function AuthLoading() {
  return (
    <div className="flex min-h-[40vh] w-full items-center justify-center">
      <p className="font-ggc text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
    </div>
  );
}
