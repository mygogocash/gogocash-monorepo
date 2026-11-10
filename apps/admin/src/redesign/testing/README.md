# Redesign test helpers (#5307 C4)

## Role matrix

`describeRoleMatrix` runs one test for each signed-in admin: an HQ Super Admin,
a country Super Admin, a region lead (API approver), a country Admin, a viewer
(`analyst@gogocash.co`), and a custom role (`night_shift`). Sessions come from
`mockAdminUsers`, `mockRoleForEmail`, `resolveAdminAuthRoleClaims` and
`resolveAdminAuthScopeClaims`. `mayChangeGlobalSetting` is Super Admin rank and
head office together, so a country Super Admin is false.

```ts
describeRoleMatrix("who may save", {
  render(persona) {
    perms.current = persona;
    renderPage();
  },
  expect: {
    hqSuperAdmin() {
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    },
    countrySuperAdmin(persona) {
      expect(persona.mayChangeGlobalSetting).toBe(false);
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    },
    // regionLead, countryAdmin, viewer, customRole too. A missing key
    // fails typecheck.
  },
});
```

`mockSessionForRole(persona)` is the `useSession()` value. `runRoleMatrix`
returns `{ passed, failed }` instead of failing the file, so a self-test can
require a planted leak to show up in `failed`.

## Mutation runner

A mutant patches one export and returns its restore. `expectMutantsKilled`
fails the test when the key assertion still passes. `runMutants` returns
`{ killed, survived }` when the test needs to see a survivor.

`vi.spyOn` on the module namespace:

```ts
await expectMutantsKilled({
  mutants: [
    {
      name: "the Apple check stays quiet",
      apply: () => {
        const spy = vi
          .spyOn(signInModel, "iosRowViolates")
          .mockReturnValue(false);
        return () => spy.mockRestore();
      },
    },
  ],
  assert: () => {
    expect(signInModel.iosRowViolates(effective)).toBe(true);
  },
});
```

`vi.doMock`, then a fresh import inside the assertion (the layout preload
tests do this):

```ts
apply: () => {
  vi.resetModules();
  vi.doMock("./signInModel", () => ({
    iosRowViolates: () => false,
  }));
  return () => {
    vi.doUnmock("./signInModel");
    vi.resetModules();
  };
},
assert: async () => {
  const model = await import("./signInModel");
  expect(model.iosRowViolates(effective)).toBe(true);
},
```

The assertion runs once before any mutant. A mutant that throws while
installing fails the run. Names must be unique.

## Error kit failures

`errorKit.ts` has the two helpers every page test of the error kit
(`ui/ErrorLine`, #5710 E5) needs. `httpFailure(status, message, headers?)` is
what the admin client rejects with when the server answers: the response itself,
with its status on top. Every call returns a new object, as every real failed
request does, and the kit reads a new object as a new line, so reject with a
fresh `httpFailure` each time (`mockImplementation(() => Promise.reject(...))`)
when a test sends the same failing request twice. `kitActions(alert)` is the
row of buttons and links drawn under an alert (Try again, Reload, Back to the
list).

```ts
api.save.mockRejectedValueOnce(
  httpFailure(503, "Counting timed out", { "x-request-id": REF_ID }),
);
expect(
  kitActions(alert).getByRole("button", { name: "Try again" }),
).toBeTruthy();
expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
```

## PNG fixtures

`makePng` and `pngDataUrl` (`pngFixture.ts`, #5710 E4) build a real PNG from
bytes at run time: a real signature, an IHDR with the size you ask for, a padding
chunk to an exact `totalBytes`, and IEND, each with its checksum. The result
passes `checkProblemReportScreenshot` from `@gogocash/contracts`, the check the
API runs, so a test can send "a screenshot" without a picture or a base64
literal in the source.
