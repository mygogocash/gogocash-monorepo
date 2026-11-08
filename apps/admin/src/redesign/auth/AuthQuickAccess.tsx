import Button from "../ui/Button";

/**
 * The classic sign-in form's internal shortcut, offered only where the mock
 * password is accepted: the guide's amber notice box with the mock account
 * button, then the line that leads on to the credentials form. Drawn from
 * the guide's tokens and the kit Button (#5705, #5807 review round 1).
 */
export default function AuthQuickAccess({
  onSignIn,
  disabled,
}: {
  onSignIn: () => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className="rounded-ggc-lg border-ggc-notice-line bg-ggc-notice mb-6 flex flex-col gap-2 border p-4">
        <p className="font-ggc text-ggc-caption text-ggc-notice-ink m-0 text-center font-medium tracking-wide uppercase">
          Quick access (internal use)
        </p>
        <Button
          variant="secondary"
          className="w-full"
          onClick={onSignIn}
          disabled={disabled}
        >
          Sign in with mock account
        </Button>
        <p className="font-ggc text-ggc-caption text-ggc-notice-ink m-0 text-center">
          admin@gogocash.co / 1234
        </p>
      </div>
      <div className="border-ggc-line mb-4 border-t pt-6">
        <p className="font-ggc text-ggc-caption text-ggc-ink-muted m-0 text-center font-medium tracking-wide uppercase">
          Or sign in with credentials
        </p>
      </div>
    </>
  );
}
