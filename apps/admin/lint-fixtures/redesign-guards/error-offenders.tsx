/**
 * Every shape the error-words rules catch (#5710 E1). Not run by vitest
 * (`lint-fixtures/` is outside `src`); the meta-test drives the gate on it.
 */
import {
  GENERIC_ERROR_MESSAGE,
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";
import Line from "@/redesign/ui/ErrorLine";

type Query = { error: Error | null };

export function genericCopy(failed: boolean) {
  return failed ? "Something went wrong. Please try again." : "";
}

export function GenericInJsx() {
  return <p>Oops, something went wrong while saving</p>;
}

export function genericConstant() {
  return GENERIC_ERROR_MESSAGE;
}

export function genericTemplate(what: string) {
  return `Something Went Wrong with ${what}`;
}

export function axiosEnglish(status: number) {
  return [
    `Request failed with status code ${status}`,
    "Network Error",
    "timeout of 30000ms exceeded",
  ];
}

export function rawMessage(error: unknown) {
  return error instanceof Error ? error.message : "Not saved.";
}

export function rawMessageAnd(error: unknown) {
  return (error instanceof Error && error.message) || "Not saved.";
}

export function castMessage(error: unknown) {
  return (error as Error).message;
}

export function axiosCastMessage(err: unknown) {
  return (err as AxiosError)?.message;
}

export function QueryMessage({ q }: { q: Query }) {
  return (
    <p>
      {(q.error as { message?: string })?.message}
      {q.error?.message}
    </p>
  );
}

export function stringified(err: Error) {
  return [String(err), `Failed: ${err}`, err.toString()];
}

export function BareQueryMessage({ error }: { error: Error | null }) {
  return <p>{error?.message}</p>;
}

export function messageIntoState(
  err: Error,
  setNotice: (words: string) => void,
) {
  setNotice(err.message);
}

export function statusFallback(error: unknown, status: number) {
  // A bare 400, 409 or 422 falls back to the generic line.
  return getApiErrorMessage(error, friendlyStatusMessage(status));
}

export function MountedOnlyOnError({ error }: { error: unknown }) {
  return (
    <>
      {error ? <Line error={error} /> : null}
      {error && <Line error={error} />}
    </>
  );
}

type AxiosError = Error;
