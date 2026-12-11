// @vitest-environment happy-dom
/**
 * Edit quest, General step (leftover-pages canvas board 4): the stored quest
 * read into the fields, the capability locks, the role gate, and every save
 * outcome of `PATCH /point/admin-quest/:id/campaign`.
 */
import React from "react";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";
import {
  questEffectiveTasksQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
import type {
  QuestEffectiveTasksResponse,
  QuestMutationCapabilities,
  ResponseQuestDate,
} from "@/types/quest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  effective: vi.fn(),
  save: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  canMutateGlobal: true,
  canChangeGlobalSetting: true,
}));

vi.mock("@/lib/query/questQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/questQueries")>()),
  fetchAdminQuests: api.list,
  // Each read answers with the revision of that moment, as the real route
  // does: a later list never changes an answer already given (#7485 review).
  fetchQuestEffectiveTasks: (questId: string) =>
    Promise.resolve(api.effective(questId)).then(answerNow),
  saveQuestCampaign: api.save,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: perms.canMutateGlobal,
    canChangeGlobalSetting: perms.canChangeGlobalSetting,
    apiRole: perms.apiRole,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import EditQuestPage from "./EditQuestPage";
import { clearUnsure, settleWrites } from "./editQuestHeld";

function quest(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
  return {
    _id: "q1",
    name: "GGQ January 2027",
    quest_type: "ggq",
    description_th: "ภารกิจเดือนมกราคม",
    description_en: "January quest",
    campaign_revision: 3,
    config_revision: 7,
    status: "scheduled",
    __v: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    // 00:00 and 23:59 in Bangkok.
    start_date: "2026-12-31T17:00:00.000Z",
    end_date: "2027-01-31T16:59:00.000Z",
    facebook_page: "https://www.facebook.com/gogocashofficial/",
    facebook_post: "",
    line: "undefined",
    banner_en: "https://media.test/banner-en.png",
    banner_th: "https://media.test/banner-th.png",
    sub_banner_en: "https://media.test/sub-en.png",
    sub_banner_th: "https://media.test/sub-th.png",
    ...over,
  };
}

/**
 * The quest's config revision on the fake server: the one in the list's
 * latest answer, as the real effective-tasks route reads the same quest.
 */
function serverRevision(): number {
  const settled = [...api.list.mock.settledResults].reverse();
  for (const result of settled) {
    if (result.type !== "fulfilled" || !Array.isArray(result.value)) continue;
    const row = (result.value as ResponseQuestDate[]).find(
      (item) => item._id === "q1",
    );
    if (row) return row.config_revision ?? 0;
  }
  return 7;
}

/** Answers whose revision is the fake server's when the read answers. */
const followsServer = new WeakSet<QuestEffectiveTasksResponse>();

/** The answer a read gets: a copy, with the revision fixed at that moment. */
function answerNow(
  answer: QuestEffectiveTasksResponse,
): QuestEffectiveTasksResponse {
  // A deliberately incomplete answer (no capabilities) passes as it is.
  if (!followsServer.has(answer)) return answer;
  return { ...answer, config_revision: serverRevision() };
}

/**
 * A capabilities answer in the API's shape. Its `config_revision` is the
 * fake server's when each read answers, unless a test names one.
 */
function caps(
  over: Partial<QuestMutationCapabilities> = {},
  configRevision?: number,
): QuestEffectiveTasksResponse {
  const answer: QuestEffectiveTasksResponse = {
    contract_version: 1,
    quest_id: "q1",
    config_revision: configRevision ?? 0,
    catalog_source: "canonical",
    stored_task_count: 0,
    // The customer-facing list is not drawn here: none is sent.
    effective_task_count: 0,
    revision_workflow: {
      workflow_enabled: false,
      task_v2_enabled: false,
      publish_ready: false,
      can_create_revision: false,
      can_publish: false,
      blockers: [],
    },
    tasks: [],
    capabilities: {
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_rewards: true,
      can_edit_presentation: true,
      can_create_revision: false,
      freeze_reason: null,
      ...over,
    },
  };
  if (configRevision === undefined) followsServer.add(answer);
  return answer;
}

function httpError(status: number, message: string, code?: string) {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: {
      status,
      data: code === undefined ? { message } : { message, code },
      headers: {},
    },
  });
}

/** The app's own client, retries kept, with no wait between them. */
function appClient() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return client;
}

function renderPage(client = appClient()) {
  return render(
    <QueryClientProvider client={client}>
      <main>
        <EditQuestPage questId="q1" />
      </main>
    </QueryClientProvider>,
  );
}

function sent(call = 0): Record<string, string> {
  const form = api.save.mock.calls[call]?.[0] as FormData;
  const out: Record<string, string> = {};
  form.forEach((value, key) => {
    out[key] = typeof value === "string" ? value : `file:${value.name}`;
  });
  return out;
}

const field = (label: string | RegExp) =>
  screen.getByLabelText(label) as HTMLInputElement;
const saveButton = () =>
  screen.getByRole("button", { name: /^(Save|Saving…)$/ }) as HTMLButtonElement;

beforeEach(() => {
  api.list.mockReset().mockResolvedValue([quest()]);
  api.effective.mockReset().mockResolvedValue(caps());
  api.save.mockReset();
  perms.apiRole = "superadmin";
  perms.canMutateGlobal = true;
  perms.canChangeGlobalSetting = true;
});

afterEach(() => {
  cleanup();
  settleWrites("q1");
  clearUnsure("q1");
});

describe("EditQuestPage: the stored quest", () => {
  it("reads the quest into the fields, dates in Bangkok, the kind fixed", async () => {
    renderPage();
    await screen.findByRole("form", { name: "General" });
    expect(field("Name").value).toBe("GGQ January 2027");
    expect(field("Starts").value).toBe("2027-01-01T00:00");
    expect(field("Ends").value).toBe("2027-01-31T23:59");
    expect(field(/^Facebook page/).value).toBe(
      "https://www.facebook.com/gogocashofficial/",
    );
    // An old "undefined" sentinel reads as empty, as in the classic editor.
    expect(field(/^LINE link/).value).toBe("");
    expect(screen.getByText(/Kind: GoGoQuest monthly\./)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "Edit quest",
    );
  });

  it("reads the quest and its capabilities again on every visit", async () => {
    const client = appClient();
    const view = renderPage(client);
    await screen.findByRole("form", { name: "General" });
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(1));
    view.unmount();
    renderPage(client);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
  });

  it("given a quest the list lacks > says so, with the way back", async () => {
    api.list.mockResolvedValue([quest({ _id: "other" })]);
    renderPage();
    expect(
      await screen.findByText("This quest is not in the list"),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Back to the quest list" })
        .getAttribute("href"),
    ).toBe("/quest");
    expect(screen.queryByRole("form", { name: "General" })).toBeNull();
  });

  it("given a refusal > the server's words, and no Try again", async () => {
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    renderPage();
    expect(await screen.findByText(/Super Admin only\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
  });
});

describe("EditQuestPage: who can change what", () => {
  it("given an admin below Super Admin > reads only, asks for no capabilities, no Save", async () => {
    perms.apiRole = "approver";
    renderPage();
    await screen.findByRole("form", { name: "General" });
    expect(screen.getByText(/Only a Super Admin/)).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
    expect(field("Starts").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(api.effective).not.toHaveBeenCalled();
  });

  it("given a country-scoped Super Admin > reads only", async () => {
    perms.canMutateGlobal = false;
    perms.canChangeGlobalSetting = false;
    renderPage();
    await screen.findByRole("form", { name: "General" });
    expect(field("Name").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("given a region lead Super Admin > reads only: a quest is a head-office setting", async () => {
    perms.canMutateGlobal = true;
    perms.canChangeGlobalSetting = false;
    renderPage();
    await screen.findByRole("form", { name: "General" });
    expect(screen.getByText(/Only a Super Admin/)).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("given an answer with no capabilities > nothing can be changed, and it says why", async () => {
    api.effective.mockResolvedValue({} as QuestEffectiveTasksResponse);
    renderPage();
    await screen.findByText(/did not say what this quest lets you change/);
    expect(field("Name").disabled).toBe(true);
    expect(field("Starts").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it("given a started quest > dates and share links locked, the name still open", async () => {
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    renderPage();
    await screen.findByText(/dates and share links are locked/);
    expect(field("Starts").disabled).toBe(true);
    expect(field("Ends").disabled).toBe(true);
    expect(field(/^Facebook page/).disabled).toBe(true);
    expect(field("Name").disabled).toBe(false);
  });

  it("given frozen presentation > the pictures are locked", async () => {
    api.effective.mockResolvedValue(caps({ can_edit_presentation: false }));
    renderPage();
    await screen.findByText("The pictures are locked for this quest.");
    const pictures = screen
      .getByRole("heading", { name: "Pictures" })
      .closest("section") as HTMLElement;
    const inputs = pictures.querySelectorAll('input[type="file"]');
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect((input as HTMLInputElement).disabled).toBe(true);
    }
    expect(field("Starts").disabled).toBe(false);
  });

  it("given the capabilities could not be read > nothing can be changed", async () => {
    api.effective.mockRejectedValue(httpError(500, "Down"));
    renderPage();
    await screen.findAllByText(
      /Could not load what this quest lets you change/,
    );
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });
});

describe("EditQuestPage: Save", () => {
  it("is off until something changes", async () => {
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    expect(saveButton().disabled).toBe(true);
  });

  it("saves the campaign on the opened revisions, reads again, then says so", async () => {
    const user = userEvent.setup();
    const savedQuest = quest({
      name: "GGQ January 2027 v2",
      campaign_revision: 4,
    });
    api.save.mockResolvedValue(savedQuest);
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.clear(field("Name"));
    await user.type(field("Name"), "GGQ January 2027 v2");
    api.list.mockResolvedValue([savedQuest]);
    const listCalls = api.list.mock.calls.length;
    await user.click(saveButton());

    const notice = await screen.findByText(/GGQ January 2027 v2 is saved\./);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({
      _id: "q1",
      campaign_revision: "3",
      expected_config_revision: "7",
      name: "GGQ January 2027 v2",
      start_date: "2026-12-31T17:00:00.000Z",
      end_date: "2027-01-31T16:59:00.000Z",
      description_th: "ภารกิจเดือนมกราคม",
      description_en: "January quest",
      line: "",
    });
    expect(sent().request_key).toMatch(/^quest-media:/);
    // No picture was picked, so none is sent and the stored ones stay.
    expect(Object.keys(sent()).some((key) => key.includes("banner"))).toBe(
      false,
    );
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls);
    expect(document.activeElement).toBe(notice.closest("[tabindex]"));
    expect(saveButton().disabled).toBe(true);
  });

  it("says it worked only after the quest was read again", async () => {
    const user = userEvent.setup();
    const savedQuest = quest({
      name: "GGQ January 2027!",
      campaign_revision: 4,
    });
    api.save.mockResolvedValue(savedQuest);
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    let answer: (value: ResponseQuestDate[]) => void = () => {};
    api.list.mockImplementation(
      () =>
        new Promise<ResponseQuestDate[]>((resolve) => {
          answer = resolve;
        }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText(/is saved\./)).toBeNull();
    await act(async () => {
      answer([savedQuest]);
    });
    expect(await screen.findByText(/is saved\./)).toBeTruthy();
  });

  it("sends once on a double click", async () => {
    const user = userEvent.setup();
    let answer: (value: ResponseQuestDate) => void = () => {};
    api.save.mockImplementation(
      () =>
        new Promise<ResponseQuestDate>((resolve) => {
          answer = resolve;
        }),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.dblClick(saveButton());
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(field("Name").disabled).toBe(true);
    await act(async () => {
      answer(quest({ name: "GGQ January 2027!", campaign_revision: 4 }));
    });
  });

  it("given an end before the start > says why on the field, focuses it, sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(field("Ends").disabled).toBe(false));
    await user.clear(field("Ends"));
    await user.type(field("Ends"), "2026-12-01T10:00");
    await user.click(saveButton());
    expect(
      screen.getByText("The end time must be after the start time."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field("Ends"));
    expect(api.save).not.toHaveBeenCalled();
  });

  it("given no answer > Try again sends the same request key", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    const retry = await screen.findByRole("button", { name: /try again/i });
    expect(screen.queryByText(/is saved\./)).toBeNull();
    api.save.mockResolvedValueOnce(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    await user.click(retry);
    await screen.findByText(/is saved\./);
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(sent(1).request_key).toBe(sent(0).request_key);
  });

  it("given a conflict > Reload, then the latest is shown and nothing older is sent", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValue(
      httpError(
        409,
        "The quest changed since you opened it.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    const reload = await screen.findByRole("button", { name: /reload/i });
    api.list.mockResolvedValue([
      quest({ name: "Renamed by someone", campaign_revision: 4 }),
    ]);
    await user.click(reload);
    expect(
      await screen.findByText(
        /Someone else saved this quest while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await user.click(
      screen.getByRole("button", { name: "Start again from the latest" }),
    );
    expect(field("Name").value).toBe("Renamed by someone");
    await user.type(field("Name"), "?");
    api.save.mockResolvedValue(quest({ campaign_revision: 5 }));
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    expect(sent(1).campaign_revision).toBe("4");
  });

  it("given a conflict and Reload reads the same copy > the conflict stays, nothing is sent", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValue(
      httpError(
        409,
        "The quest changed since you opened it.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    const reload = await screen.findByRole("button", { name: /reload/i });
    const reads = api.list.mock.calls.length;
    await user.click(reload);
    await waitFor(() =>
      expect(api.list.mock.calls.length).toBeGreaterThan(reads),
    );
    const still = await screen.findByText(
      /still the copy the save was refused on/,
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(still).toBeTruthy();
    expect(screen.getByRole("button", { name: /reload/i })).toBeTruthy();
    expect(field("Name").value).toContain("!");
    // Save from the same copy would be refused the same way: it stays off,
    // even after another change (#7489 review).
    await user.type(field("Name"), "?");
    expect(saveButton().disabled).toBe(true);
    await user.click(saveButton());
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("given someone else's new picture while editing the name > says so instead of carrying on", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    // Only a stored picture moved: the words and dates are as they were.
    api.list.mockResolvedValue([
      quest({
        banner_en: "https://media.example/someone-else.png",
        campaign_revision: 4,
      }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await screen.findByText(
        /Someone else saved this quest while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
  });

  it("given someone else's save while nothing is typed > the fields follow it", async () => {
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    api.list.mockResolvedValue([
      quest({ name: "Renamed by someone", campaign_revision: 4 }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(field("Name").value).toBe("Renamed by someone"));
    expect(screen.queryByText(/while you were editing/)).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("given a refusal > the server's words, nothing claimed", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValue(httpError(403, "Super Admin only."));
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    const form = screen.getByRole("form", { name: "General" });
    expect(await within(form).findByText(/Super Admin only\./)).toBeTruthy();
    expect(screen.queryByText(/is saved\./)).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    // Sending the same draft again cannot change a refusal: Save stays off,
    // by button and by Enter, until the draft changes (#7489 review).
    expect(saveButton().disabled).toBe(true);
    fireEvent.submit(form);
    // Let a save the submit might have started reach the API before counting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(field("Name").value).toMatch(/!$/);
    await user.type(field("Name"), "?");
    expect(saveButton().disabled).toBe(false);
  });

  it("given a cleared name > says why on the field, sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.clear(field("Name"));
    await user.click(saveButton());
    expect(
      screen.getByText(
        "Enter a name. A quest's name can be changed, not removed.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field("Name"));
    expect(api.save).not.toHaveBeenCalled();
  });

  it("given the save answered but the read after it failed > the answer stands, not the older copy", async () => {
    const user = userEvent.setup();
    api.save.mockResolvedValue(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    api.list.mockRejectedValue(httpError(503, "Down"));
    await user.click(saveButton());
    const notice = await screen.findByText(/The quest could not be read again/);
    expect(field("Name").value).toBe("GGQ January 2027!");
    expect(saveButton().disabled).toBe(true);
    expect(document.activeElement).toBe(notice.closest("[tabindex]"));

    // Nothing can be changed or saved until the quest is read again, and
    // reading never resends.
    expect(field("Name").disabled).toBe(true);
    const readAgain = screen.getByRole("button", {
      name: "Read the quest again",
    });
    const listCalls = api.list.mock.calls.length;
    await user.click(readAgain);
    const failed = await screen.findByText(/The quest still could not be read/);
    expect(failed.closest("[role='status']")).not.toBeNull();
    expect(document.activeElement).toBe(failed.closest("[tabindex]"));
    expect(saveButton().disabled).toBe(true);
    api.list.mockResolvedValue([
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    ]);
    await user.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    // The button goes away: focus lands on the words, not on the page.
    const read = await screen.findByText(/The quest was read again\./);
    expect(document.activeElement).toBe(read.closest("[tabindex]"));
    expect(
      screen.queryByRole("button", { name: "Read the quest again" }),
    ).toBeNull();
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls);
    expect(api.save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "?");
    expect(saveButton().disabled).toBe(false);
  });

  it("given the read after a save refused > the server's words, no retry, writes stay off", async () => {
    const user = userEvent.setup();
    api.save.mockResolvedValue(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    api.list.mockRejectedValue(httpError(503, "Down"));
    await user.click(saveButton());
    await screen.findByText(/The quest could not be read again/);
    api.list.mockRejectedValue(httpError(403, "Your access was removed."));
    await user.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    expect(
      (await screen.findAllByText(/Your access was removed\./)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Read the quest again" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it("given the read after a save held offline > writes stay off until a read comes back", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    api.save.mockImplementation(async () => {
      // The save answers, then the connection drops before the read.
      onlineManager.setOnline(false);
      return quest({ name: "GGQ January 2027!", campaign_revision: 4 });
    });
    try {
      await user.click(saveButton());
      await screen.findByText(/The quest could not be read again/);
      expect(field("Name").disabled).toBe(true);
      expect(saveButton().disabled).toBe(true);
      // The list holds the save by the time the connection is back.
      api.list.mockResolvedValue([
        quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
      ]);
    } finally {
      onlineManager.setOnline(true);
    }
    // Back online, the held read goes out; once it is back with the save,
    // writes open. A read without the save keeps them off (#7485 review).
    await waitFor(() => expect(field("Name").disabled).toBe(false));
  });

  it("given a revisit > the cached quest shows, but nothing is written until this visit's read is back", async () => {
    const client = appClient();
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    view.unmount();
    let answer: (rows: ResponseQuestDate[]) => void = () => undefined;
    api.list.mockReturnValueOnce(
      new Promise<ResponseQuestDate[]>((resolve) => {
        answer = resolve;
      }),
    );
    renderPage(client);
    expect(field("Name").value).toBe("GGQ January 2027");
    // The capabilities are back; the quest's own read is not.
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    await act(async () => {
      answer([quest({ name: "Renamed meanwhile", campaign_revision: 4 })]);
    });
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    expect(field("Name").value).toBe("Renamed meanwhile");
  });
});

describe("EditQuestPage: a save with no clear answer", () => {
  async function saveWithNoAnswer(client = appClient()) {
    const user = userEvent.setup();
    api.save.mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    await screen.findByRole("button", { name: /try again/i });
    return { user, view, client };
  }

  it("keeps the fields as sent and every write off, across a revisit", async () => {
    const { view, client } = await saveWithNoAnswer();
    expect(field("Name").value).toBe("GGQ January 2027!");
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    view.unmount();
    renderPage(client);
    expect(await screen.findByText(/no clear answer/)).toBeTruthy();
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    expect(field("Name").value).toBe("GGQ January 2027!");
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it("given a save that fails after a revisit > the fields take what it sent", async () => {
    const user = userEvent.setup();
    let fail: (error: Error) => void = () => undefined;
    api.save.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const client = appClient();
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    view.unmount();
    renderPage(client);
    // Back while it is still out: the stored name shows, every write off.
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    expect(field("Name").value).toBe("GGQ January 2027");
    await act(async () => {
      fail(new Error("timeout of 30000ms exceeded"));
    });
    await screen.findByText(/no clear answer/);
    expect(field("Name").value).toBe("GGQ January 2027!");
  });

  it("Send it again after a revisit sends the same save under the same key", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    api.save.mockResolvedValueOnce(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Send it again" }),
    );
    await screen.findByText(/is saved\./);
    expect(sent(1).request_key).toBe(sent(0).request_key);
    expect(sent(1).name).toBe("GGQ January 2027!");
    expect(sent(1).campaign_revision).toBe("3");
  });

  it("Check, and the quest has not moved > not saved: the change is kept and the fields open", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    await user.click(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    );
    const words = await screen.findByText(
      /Your save was not in the quest just read\./,
    );
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    expect(field("Name").value).toBe("GGQ January 2027!");
    expect(saveButton().disabled).toBe(false);
  });

  it("Check, and the quest holds the change > says it is saved", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    api.list.mockResolvedValue([
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    ]);
    await user.click(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    );
    const notice = await screen.findByText(/GGQ January 2027! is saved\./);
    expect(document.activeElement).toBe(notice.closest("[tabindex]"));
    expect(screen.queryByText(/while you were editing/)).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("Check, and someone else's change is stored > says so; the fields stay off until Start again", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    api.list.mockResolvedValue([
      quest({ name: "Renamed by someone", campaign_revision: 4 }),
    ]);
    await user.click(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    );
    const alert = await screen.findByText(/Someone else saved this quest/);
    expect(document.activeElement).toBe(alert);
    expect(saveButton().disabled).toBe(true);
  });

  it.each([
    ["left on the line > General's heading takes it", false],
    ["moved elsewhere > it stays there", true],
  ])(
    "Check finds someone else's change, then a read takes the stale line away, focus %s; a later stale line never takes it (#7485 review)",
    async (_label, movedAway) => {
      const { user, view, client } = await saveWithNoAnswer();
      view.unmount();
      renderPage(client);
      api.list.mockResolvedValue([
        quest({ name: "Renamed by someone", campaign_revision: 4 }),
      ]);
      await user.click(
        await screen.findByRole("button", { name: "Check if it was saved" }),
      );
      const alert = await screen.findByText(/Someone else saved this quest/);
      expect(document.activeElement).toBe(alert);
      // Somewhere the admin moved focus, outside the line.
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      onTestFinished(() => elsewhere.remove());
      if (movedAway) elsewhere.focus();
      // The next read: the rename undone, so General's own fields are as the
      // held save found them. The edit carries on and the focused line goes.
      api.list.mockResolvedValue([quest({ campaign_revision: 5 })]);
      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      expect(screen.queryByText(/Someone else saved this quest/)).toBeNull();
      expect(field("Name").value).toBe("GGQ January 2027!");
      // Focus is on the step's heading, not lost on the page, or where the
      // admin put it.
      expect(document.activeElement).toBe(
        movedAway
          ? elsewhere
          : screen.getByRole("heading", { name: "General" }),
      );
      // The admin moves on. A later read with someone else's change draws
      // the stale line, which never takes focus unasked.
      field("Name").focus();
      api.list.mockResolvedValue([
        quest({ name: "Renamed again", campaign_revision: 6 }),
      ]);
      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      expect(
        await screen.findByText(/Someone else saved this quest/),
      ).toBeTruthy();
      expect(document.activeElement).toBe(field("Name"));
    },
  );

  it("Check, and the read is refused > the server's words, no Check again, still held", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await user.click(check);
    const refusal = await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    // Said once, by the page's own list line (#7485 review).
    expect(
      screen.queryAllByText(/Super Admin only\./, {
        selector: "[role='alert']",
      }),
    ).toHaveLength(1);
    // Checking again cannot change a refusal (#7489 review).
    expect(
      screen.queryByRole("button", { name: "Check if it was saved" }),
    ).toBeNull();
    expect(document.activeElement).toBe(refusal);
    expect(screen.getByText(/no clear answer/)).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
  });

  it("Check refused, then a list read lands > Check is back, the save still held (#7485 review)", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await user.click(check);
    await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    expect(
      screen.queryByRole("button", { name: "Check if it was saved" }),
    ).toBeNull();
    // Access is back and the list reads again.
    api.list.mockResolvedValue([quest()]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    ).toBeTruthy();
    expect(screen.getByText(/no clear answer/)).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("Check, and the read fails > still held, and it says so", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockRejectedValue(httpError(503, "Down"));
    await user.click(check);
    expect(
      await screen.findByText(/still not known whether the save went through/),
    ).toBeTruthy();
    expect(screen.getByText(/no clear answer/)).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
  });

  it("Check while offline > the held read is not taken for an answer", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    onlineManager.setOnline(false);
    try {
      await user.click(check);
      expect(
        await screen.findByText(
          /still not known whether the save went through/,
        ),
      ).toBeTruthy();
      expect(field("Name").disabled).toBe(true);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("Check, and the list lacks the quest > still held: a missing row says nothing", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockResolvedValue([quest({ _id: "other" })]);
    await user.click(check);
    // Never the empty state, which reads as a removed quest: the held save
    // stays said, with a read (#7489 review).
    await screen.findByText(
      /Your last General save got no clear answer.*The quest is not in the list just read/,
    );
    expect(screen.queryByText("This quest is not in the list")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    await screen.findByText(/The quest was still not in the list just read/);
    expect(document.activeElement?.textContent).toMatch(
      /still not in the list/,
    );
    api.list.mockResolvedValue([quest()]);
    await user.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    // The quest is back with its held save: focus is on its Check.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Check if it was saved"),
    );
    expect(screen.getByText(/no clear answer/)).toBeTruthy();
    // The read settled nothing: after leaving and coming back, the hold stays.
    cleanup();
    api.list.mockResolvedValue([quest()]);
    renderPage(client);
    expect(await screen.findByText(/no clear answer/)).toBeTruthy();
    expect(field("Name").value).toBe("GGQ January 2027!");
  });

  it("the list lacks the quest, and Read again is refused > the server's words, no Read again, the hold stays said", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    renderPage(client);
    const check = await screen.findByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockResolvedValue([quest({ _id: "other" })]);
    await user.click(check);
    await screen.findByText(/The quest is not in the list just read/);
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await user.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    const refusal = await screen.findByRole("alert");
    expect(refusal.textContent).toMatch(/Super Admin only\./);
    // Trying again cannot change a refusal (#7489 review).
    expect(
      screen.queryByRole("button", { name: "Read the quest again" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(
      screen.getByText(/Your last General save got no clear answer/),
    ).toBeTruthy();
    expect(document.activeElement).toBe(refusal);
    expect(
      screen.getByRole("link", { name: "Back to the quest list" }),
    ).toBeTruthy();
  });

  it("given a refused resend > the first save's Check stays", async () => {
    const { user, view, client } = await saveWithNoAnswer();
    view.unmount();
    const again = renderPage(client);
    api.save.mockRejectedValueOnce(httpError(403, "Super Admin only."));
    await user.click(
      await screen.findByRole("button", { name: "Send it again" }),
    );
    await screen.findAllByText(/Super Admin only\./);
    expect(screen.getByText(/no clear answer/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Check if it was saved" }),
    ).toBeTruthy();
    // Sending a refused save again cannot change the answer (#7489 review).
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    // Nor after leaving and coming back (#7485 review).
    again.unmount();
    const reads = api.effective.mock.calls.length;
    renderPage(client);
    await screen.findByRole("button", { name: "Check if it was saved" });
    // Wait for this visit's reads, which are what open the page's writes.
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(reads),
    );
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(api.save).toHaveBeenCalledTimes(2);
  });

  it("Check finds a new picture it cannot attribute > the doubt and the picked file survive a revisit, until Start again", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));
    const client = appClient();
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    const file = new File([new Uint8Array([1, 2, 3])], "hero.png", {
      type: "image/png",
    });
    await user.upload(field("Banner EN"), file);
    await user.click(saveButton());
    await screen.findByRole("button", { name: /try again/i });
    view.unmount();
    const second = renderPage(client);
    api.list.mockResolvedValue([
      quest({
        campaign_revision: 4,
        banner_en: "https://media.test/banner-en-new.png",
      }),
    ]);
    await user.click(
      await screen.findByRole("button", { name: "Check if it was saved" }),
    );
    expect(
      await screen.findByText(/cannot tell whether it is yours/),
    ).toBeTruthy();
    second.unmount();
    renderPage(client);
    // Back again: the doubt and the picked file are still here, Save off.
    expect(
      await screen.findByText(/cannot tell whether it is yours/),
    ).toBeTruthy();
    expect(screen.getByText("hero.png")).toBeTruthy();
    // Every read is back and the fields are open: only the doubt keeps Save off.
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    expect(saveButton().disabled).toBe(true);
    await user.click(
      screen.getByRole("button", { name: "Start again from the latest" }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "General" }),
      ),
    );
    // happy-dom focuses any element, so pin the focus target itself.
    expect(screen.getByRole("heading", { name: "General" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    expect(screen.queryByText(/cannot tell whether it is yours/)).toBeNull();
    expect(screen.queryByText("hero.png")).toBeNull();
  });

  it("given the role lost while a save is held > Check stays, no resend", async () => {
    const { view, client } = await saveWithNoAnswer();
    // Try again on the error line follows today's permission too.
    perms.canChangeGlobalSetting = false;
    const tree = (
      <QueryClientProvider client={client}>
        <main>
          <EditQuestPage questId="q1" />
        </main>
      </QueryClientProvider>
    );
    view.rerender(tree);
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    // After a revisit the held notice shows; losing the role in place hides
    // its resend and keeps its Check.
    perms.canChangeGlobalSetting = true;
    view.unmount();
    const again = renderPage(client);
    await screen.findByRole("button", { name: "Send it again" });
    perms.canChangeGlobalSetting = false;
    again.rerender(tree);
    expect(
      screen.getByRole("button", { name: "Check if it was saved" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
  });

  it("given a refusal > nothing is held: the fields open again", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValue(httpError(403, "Super Admin only."));
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    await user.click(saveButton());
    await screen.findAllByText(/Super Admin only\./);
    expect(field("Name").disabled).toBe(false);
  });
});

describe("EditQuestPage: General, review round 7", () => {
  it("given a held save that changed a date, then the quest started > Check stays, no Send it again (#7485 review)", async () => {
    const user = userEvent.setup();
    const client = appClient();
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    fireEvent.change(field("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    api.save.mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));
    await user.click(saveButton());
    await screen.findByRole("button", { name: "Check if it was saved" });
    view.unmount();
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    renderPage(client);
    expect(
      await screen.findByText(/this save cannot be sent again/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Check if it was saved" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("given a rate limit on a date change, then the quest started > the wait ends without sending, and Undo is offered", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    fireEvent.change(field("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    await user.type(field("Name"), "!");
    api.save.mockRejectedValueOnce(
      Object.assign(new Error("Too many requests"), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { message: "Too many requests" },
          headers: { "retry-after": "1" },
        },
      }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await screen.findByRole(
        "button",
        { name: "Undo the date and link changes" },
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    // The wait ends (the fields open again) without a second send.
    await waitFor(() => expect(field("Name").disabled).toBe(false), {
      timeout: 3000,
    });
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(field("Name").value).toBe("GGQ January 2027!");
  });

  it("given a date changed, then the quest started > Save waits until the date change is undone, the name kept", async () => {
    const user = userEvent.setup();
    api.save.mockResolvedValue(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    fireEvent.change(field("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    await user.type(field("Name"), "!");
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    await act(async () => {
      await client.invalidateQueries();
    });
    const words = await screen.findByText(
      /your changes to them cannot be saved/,
    );
    expect(saveButton().disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "General" }));
    expect(api.save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(words);
    await user.click(
      screen.getByRole("button", { name: "Undo the date and link changes" }),
    );
    expect(field("Starts").value).toBe("2027-01-01T00:00");
    expect(field("Name").value).toBe("GGQ January 2027!");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "General" }),
      ),
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(sent().name).toBe("GGQ January 2027!");
  });

  it("given the read after a save returns an older copy > says so, and every write waits for a read that has the save", async () => {
    const user = userEvent.setup();
    api.save.mockResolvedValue(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    // The list still answers with revision 3.
    await user.click(saveButton());
    expect(
      await screen.findByText(
        /The quest just read does not show this save yet/,
      ),
    ).toBeTruthy();
    expect(field("Name").disabled).toBe(true);
  });
});

describe("EditQuestPage: General, review round 23", () => {
  it("given a held date change and the quest starts while the page is open > no Try again, Check stays (#7485 review)", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    fireEvent.change(field("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    api.save.mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));
    await user.click(saveButton());
    await screen.findByRole("button", { name: /try again/i });
    // The quest starts: the next capabilities read locks the dates.
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    await act(async () => {
      await client.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey("q1"),
      });
    });
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    // Try again would resend a date that is locked now: it goes, and Check
    // stays on the same line.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /try again/i })).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Check if it was saved" }),
    ).toBeTruthy();
    expect(field("Starts").disabled).toBe(true);
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it("given capabilities that answer for an older revision than the list > every write off until they catch up (#7485 review)", async () => {
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    // The first read answers for revision 7. The read it asks for is held
    // open, so the checks below run while the older answer is the only one.
    let answerSecond: (answer: QuestEffectiveTasksResponse) => void = () => {};
    api.effective.mockResolvedValueOnce(caps({}, 7)).mockReturnValueOnce(
      new Promise<QuestEffectiveTasksResponse>((resolve) => {
        answerSecond = resolve;
      }),
    );
    renderPage();
    await screen.findByRole("form", { name: "General" });
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    expect(field("Name").disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    // A read that answers for the list's revision opens the step.
    await act(async () => {
      answerSecond(caps({}, 8));
    });
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    expect(field("Starts").disabled).toBe(false);
    expect(api.effective).toHaveBeenCalledTimes(2);
  });
});

describe("EditQuestPage: General, fresh review round 1", () => {
  const thaiBox = () =>
    screen.getByRole("textbox", { name: "Thai" }) as HTMLInputElement;

  it("given a Thai card line a reader counts within 160 but the API counts over > says so on the box, sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    // 27 times "สวัสดี": 108 characters to a reader, 162 to `@MaxLength(160)`.
    const thai = "สวัสดี".repeat(27);
    fireEvent.change(thaiBox(), { target: { value: thai } });
    expect(thaiBox()).toHaveAccessibleDescription(
      /162 of 160 characters, 2 too many/,
    );
    await user.click(saveButton());
    expect(api.save).not.toHaveBeenCalled();
    expect(thaiBox()).toHaveAccessibleDescription(
      /The Thai card line is 160 characters at most, each Thai mark counted\./,
    );
    // The over-long box itself takes focus, so the admin lands on it.
    await waitFor(() => expect(document.activeElement).toBe(thaiBox()));

    fireEvent.change(thaiBox(), { target: { value: thai.slice(0, 160) } });
    expect(thaiBox()).toHaveAccessibleDescription(/160 of 160 characters/);
    api.save.mockResolvedValue(quest({ campaign_revision: 4 }));
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(sent().description_th).toBe(thai.slice(0, 160));
  });

  it("given another admin's save that moved only the revisions > the edit carries on, and Save sends on the latest", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    // A Rewards or Tasks save: the revisions move, this step's fields do not.
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByText(/while you were editing/)).toBeNull();
    expect(field("Name").value).toBe("GGQ January 2027!");
    api.save.mockResolvedValue(
      quest({
        name: "GGQ January 2027!",
        campaign_revision: 4,
        config_revision: 8,
      }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({
      name: "GGQ January 2027!",
      campaign_revision: "3",
      expected_config_revision: "8",
    });
  });

  it("given another admin's save that moved a date within the same minute > still says so, Save off, nothing older sent", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    // 00:00:00 to 00:00:30 in Bangkok: the box shows the same minute, but the
    // stored instant moved, and a save would write the old one back.
    api.list.mockResolvedValue([
      quest({ start_date: "2026-12-31T17:00:30.000Z", campaign_revision: 4 }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await screen.findByText(
        /Someone else saved this quest while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await user.click(saveButton());
    expect(api.save).not.toHaveBeenCalled();
  });

  it("given another admin's save that changed this step's words > still says so, Save off", async () => {
    const user = userEvent.setup();
    const client = appClient();
    renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    api.list.mockResolvedValue([
      quest({ description_en: "Changed by someone", campaign_revision: 4 }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await screen.findByText(
        /Someone else saved this quest while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
  });
});

describe("EditQuestPage: General, CodeRabbit round on #7485", () => {
  it("given the list still older than a save's answer, and a revisit > the saved copy shows, every write off", async () => {
    const user = userEvent.setup();
    const client = appClient();
    api.save.mockResolvedValue(
      quest({ name: "GGQ January 2027!", campaign_revision: 4 }),
    );
    const view = renderPage(client);
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    await user.type(field("Name"), "!");
    // The list still answers with revision 3 and the old name.
    await user.click(saveButton());
    await screen.findByText(/The quest just read does not show this save yet/);
    view.unmount();
    renderPage(client);
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(2));
    await act(async () => {});
    // The confirmed answer, not the older row the list still holds.
    expect(field("Name").value).toBe("GGQ January 2027!");
    expect(field("Name").disabled).toBe(true);
  });

  it("given a date change refused for an older copy, and a read where only the campaign revision moved > the conflict stays, Save off", async () => {
    const user = userEvent.setup();
    api.save.mockRejectedValue(
      httpError(
        409,
        "Quest schedule changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    await waitFor(() => expect(field("Name").disabled).toBe(false));
    fireEvent.change(field("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    await user.click(saveButton());
    const reload = await screen.findByRole("button", { name: /reload/i });
    // The schedule is checked against the config revision, which has not
    // moved: a Save from here is refused the same way.
    api.list.mockResolvedValue([quest({ campaign_revision: 4 })]);
    await user.click(reload);
    expect(
      await screen.findByText(/still the copy the save was refused on/),
    ).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await user.click(saveButton());
    expect(api.save).toHaveBeenCalledTimes(1);
  });
});
