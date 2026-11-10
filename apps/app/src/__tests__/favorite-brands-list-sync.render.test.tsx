import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchFavoriteOffers = vi.fn();
const toggleFavoriteOffer = vi.fn();

vi.mock("@mobile/account/favoriteResource", () => ({
  fetchFavoriteOffers: (...args: unknown[]) => fetchFavoriteOffers(...args),
  toggleFavoriteOffer: (...args: unknown[]) => toggleFavoriteOffer(...args),
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    appEnv: "test",
    frontendUrl: "http://localhost:8081",
    posthogHost: "",
    posthogKey: "",
    sentryDsn: "",
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "favorites-user", access_token: "session-token" }),
}));

let sessionUsable = true;

vi.mock("@mobile/auth/sessionValidity", () => ({
  hasUsableMobileSessionToken: () => sessionUsable,
}));

function brand(id: string) {
  return { id, name: `Brand ${id}`, logo: `https://cdn.test/${id}.png`, tint: "#000", href: `/shop/${id}` };
}

function serverList(...ids: string[]) {
  return { ids, brands: ids.map(brand) };
}

async function renderProvider() {
  const { render } = await vi.importActual<typeof import("@testing-library/react")>(
    "@testing-library/react",
  );
  const { FavoriteBrandsProvider, useFavoriteBrands } = await import(
    "@mobile/account/FavoriteBrandsProvider"
  );

  function Probe() {
    const { favoriteBrands, toggleFavorite } = useFavoriteBrands();
    return createElement(
      "div",
      {},
      createElement(
        "span",
        { "data-testid": "favorite-brands" },
        favoriteBrands === null ? "null" : favoriteBrands.map((entry) => entry.id).join(","),
      ),
      createElement("button", { "data-testid": "toggle-a", onClick: () => toggleFavorite("a") }, "a"),
      createElement("button", { "data-testid": "toggle-b", onClick: () => toggleFavorite("b") }, "b"),
    );
  }

  const tree = () => createElement(FavoriteBrandsProvider, {}, createElement(Probe));
  const view = render(tree());
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("FavoriteBrandsProvider keeps the favorites list in step with the hearts", () => {
  beforeEach(() => {
    fetchFavoriteOffers.mockReset();
    toggleFavoriteOffer.mockReset();
    sessionUsable = true;
    vi.resetModules();
  });

  it("given a loaded list > when the session ends and a new sign-in is still loading > then the list is loading, not empty", async () => {
    fetchFavoriteOffers
      .mockResolvedValueOnce(serverList("a"))
      .mockReturnValueOnce(new Promise(() => {}));

    const view = await renderProvider();
    await flush();
    expect(view.getByTestId("favorite-brands").textContent).toBe("a");

    sessionUsable = false;
    await act(async () => {
      view.rerenderTree();
    });
    sessionUsable = true;
    await act(async () => {
      view.rerenderTree();
    });

    expect(view.getByTestId("favorite-brands").textContent).toBe("null");
  });

  it("given a loaded list > when the member hearts a new brand and the save succeeds > then the list re-reads and includes it", async () => {
    fetchFavoriteOffers
      .mockResolvedValueOnce(serverList("a"))
      .mockResolvedValueOnce(serverList("a", "b"));
    toggleFavoriteOffer.mockResolvedValue(undefined);

    const view = await renderProvider();
    await flush();
    expect(view.getByTestId("favorite-brands").textContent).toBe("a");

    await act(async () => {
      view.getByTestId("toggle-b").click();
    });
    await flush();

    expect(view.getByTestId("favorite-brands").textContent).toBe("a,b");
    expect(fetchFavoriteOffers).toHaveBeenCalledTimes(2);
  });

  it("given a loaded list > when the member un-hearts a brand > then it leaves the list at once, before the save settles", async () => {
    fetchFavoriteOffers.mockResolvedValue(serverList("a", "b"));
    toggleFavoriteOffer.mockReturnValue(new Promise(() => {}));

    const view = await renderProvider();
    await flush();
    expect(view.getByTestId("favorite-brands").textContent).toBe("a,b");

    await act(async () => {
      view.getByTestId("toggle-a").click();
    });

    expect(view.getByTestId("favorite-brands").textContent).toBe("b");
  });

  it("given a heart saved while the first load is in flight > then the list is re-read once that load settles", async () => {
    let resolveFirst: ((value: ReturnType<typeof serverList>) => void) | null = null;
    fetchFavoriteOffers
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(serverList("a", "b"));
    toggleFavoriteOffer.mockResolvedValue(undefined);

    const view = await renderProvider();
    await act(async () => {
      view.getByTestId("toggle-b").click();
    });
    await flush();
    expect(fetchFavoriteOffers).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst?.(serverList("a"));
    });
    await flush();

    expect(fetchFavoriteOffers).toHaveBeenCalledTimes(2);
    expect(view.getByTestId("favorite-brands").textContent).toBe("a,b");
  });

  it("given an un-heart whose save fails > then the brand comes back to the list", async () => {
    fetchFavoriteOffers.mockResolvedValue(serverList("a", "b"));
    toggleFavoriteOffer.mockRejectedValue(new Error("network"));

    const view = await renderProvider();
    await flush();

    await act(async () => {
      view.getByTestId("toggle-a").click();
    });
    await flush();

    expect(view.getByTestId("favorite-brands").textContent).toBe("a,b");
  });
});
