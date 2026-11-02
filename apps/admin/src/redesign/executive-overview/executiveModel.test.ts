import { describe, expect, it } from "vitest";

import { formatDateTimeParts } from "../format";
import {
  CARD_LABELS,
  NOT_YET,
  buildBrands,
  buildCards,
  buildChart,
  buildExportCsv,
  buildPartners,
  buildRisks,
  brandsSentence,
  chartTitle,
  exportFileName,
  loadingSentence,
  periodRange,
  scorecardSentence,
  type ScoreCard,
} from "./executiveModel";
import {
  THB_NOW,
  USD_BEFORE,
  USD_NOW,
  executiveAnswer,
  noSalesAnswer,
} from "./executiveSample";

const day = (iso: string) => formatDateTimeParts(iso).date;

/** "2,480,320.00 THB Up 8.2%" for each line of a card. */
function read(card: ScoreCard | undefined): string[] {
  if (!card) throw new Error("no such card");
  return card.lines.map((line) =>
    [line.value, line.unit, line.delta?.text ?? card.note ?? ""]
      .filter(Boolean)
      .join(" "),
  );
}

function card(cards: ScoreCard[], key: ScoreCard["key"]) {
  return cards.find((c) => c.key === key);
}

describe("periodRange", () => {
  const now = new Date(2026, 9, 15, 12, 0, 0);

  it("sends the four windows as the API names them", () => {
    expect(periodRange("7D", now)).toBe("7d");
    expect(periodRange("30D", now)).toBe("30d");
    expect(periodRange("90D", now)).toBe("90d");
    expect(periodRange("All", now)).toBe("all");
  });

  it("sends This month and Last month as calendar windows the API reads", () => {
    expect(periodRange("This month", now)).toBe("custom:2026-10-01:2026-10-15");
    expect(periodRange("Last month", now)).toBe("custom:2026-09-01:2026-09-30");
  });
});

describe("the scorecard sentence", () => {
  it("names the window and the window before", () => {
    const answer = executiveAnswer();
    expect(scorecardSentence("30D", answer)).toBe(
      `${day(answer.period.from).slice(0, 5)} to ${day(answer.period.to)}, against the 30 days before. Pick a number to chart it.`,
    );
  });

  it("says a one-day window is against the day before", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-10-31T17:00:00.000Z",
        to: "2026-11-01T16:59:59.999Z",
      },
    });
    expect(scorecardSentence("This month", answer)).toBe(
      "01/11 to 01/11/2026, against the day before. Pick a number to chart it.",
    );
  });

  it("names no window before when the server sends none", () => {
    const answer = executiveAnswer();
    expect(
      scorecardSentence("30D", {
        ...answer,
        kpis: { ...answer.kpis, prior: null },
      }),
    ).toBe(
      `${day(answer.period.from).slice(0, 5)} to ${day(answer.period.to)}. Pick a number to chart it.`,
    );
  });

  it("says All has no period before", () => {
    const answer = executiveAnswer({ range: "all" });
    expect(scorecardSentence("All", answer)).toBe(
      `All time, to ${day(answer.period.to)}. Pick a number to chart it.`,
    );
  });

  it("says what is loading before the dates are known", () => {
    expect(loadingSentence("30D")).toBe(
      "Loading the numbers for the last 30 days.",
    );
    expect(loadingSentence("Last month")).toBe(
      "Loading the numbers for last month.",
    );
  });
});

describe("buildCards (board 1A)", () => {
  it("keeps the board's eight cards in the board's order", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(cards.map((c) => c.label)).toEqual([
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
      "Approved by partners",
      "Members",
      "New members",
      "Live brands",
      "Withdrawal fees kept",
    ]);
  });

  it("reads each figure against the period before", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(read(card(cards, "sales"))).toEqual(["2,480,320.00 THB Up 8.2%"]);
    expect(read(card(cards, "commission"))).toEqual(["96,412.50 THB Up 11.0%"]);
    expect(read(card(cards, "conversions"))).toEqual(["1,284 Up 16.5%"]);
    expect(read(card(cards, "approved"))).toEqual(["62.4%"]);
    expect(read(card(cards, "members"))).toEqual(["18,240 Up 1.7%"]);
    expect(read(card(cards, "newMembers"))).toEqual(["312 Down 8.5%"]);
    expect(read(card(cards, "liveBrands"))).toEqual(["204 of 633 Right now"]);
    expect(read(card(cards, "fees"))).toEqual(["6,240.00 THB All time"]);
  });

  it("labels the partners' payout as commission; member cashback and GoGoCash's share are not sent yet", () => {
    const commission = card(buildCards(executiveAnswer(), "30D"), "commission");
    expect(CARD_LABELS.commission).toBe("Commission from partners");
    expect(commission?.notYetParts).toEqual([
      "Cashback to members",
      "GoGoCash's share",
    ]);
  });

  it("gives each currency its own line and change, never added or converted", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [THB_NOW, USD_NOW],
        priorCurrencyBreakdown: [USD_BEFORE, { ...THB_NOW, gmv: 2292348 }],
      }),
      "30D",
    );
    expect(read(card(cards, "sales"))).toEqual([
      "2,480,320.00 THB Up 8.2%",
      "1,520.40 USD Up 8.6%",
    ]);
    expect(read(card(cards, "commission"))).toEqual([
      "96,412.50 THB No change",
      "61.25 USD Down 12.5%",
    ]);
  });

  it("1E: a block the server does not send is Not available yet, never 0", () => {
    const cards = buildCards(
      executiveAnswer({
        conversionHealth: undefined,
        catalogHealth: undefined,
        withdrawQueue: undefined,
      }),
      "30D",
    );
    for (const key of ["approved", "liveBrands", "fees"] as const) {
      expect(card(cards, key)?.lines).toEqual([]);
    }
    expect(NOT_YET).toBe("Not available yet");
  });

  it("1F: a period with no sales says so, and the approval rate has nothing to rate", () => {
    const cards = buildCards(noSalesAnswer(), "7D");
    expect(read(card(cards, "sales"))).toEqual(["0.00 THB No sales"]);
    expect(read(card(cards, "commission"))).toEqual(["0.00 THB No sales"]);
    expect(read(card(cards, "conversions"))).toEqual(["0 No sales"]);
    expect(read(card(cards, "approved"))).toEqual(["— No conversions to rate"]);
    expect(read(card(cards, "members"))).toEqual(["18,240 Up 1.7%"]);
    expect(read(card(cards, "newMembers"))).toEqual(["4 Down 33.3%"]);
  });

  it("This month and Last month compare with the same number of days before", () => {
    for (const period of ["This month", "Last month"] as const) {
      const cards = buildCards(executiveAnswer(), period);
      expect(read(card(cards, "sales"))).toEqual(["2,480,320.00 THB Up 8.2%"]);
      expect(read(card(cards, "conversions"))).toEqual(["1,284 Up 16.5%"]);
      expect(read(card(cards, "newMembers"))).toEqual(["312 Down 8.5%"]);
      expect(read(card(cards, "members"))).toEqual(["18,240 Up 1.7%"]);
    }
  });

  it("a currency only the period before had shows 0.00 in it, against what it had", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [THB_NOW],
        priorCurrencyBreakdown: [{ ...THB_NOW, gmv: 2292348 }, USD_BEFORE],
      }),
      "30D",
    );
    expect(read(card(cards, "sales"))).toEqual([
      "2,480,320.00 THB Up 8.2%",
      "0.00 USD Down 100.0%",
    ]);
  });

  it("draws no trend line from a single point", () => {
    const answer = executiveAnswer();
    const cards = buildCards(
      executiveAnswer({
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-10-15"],
            series: [{ name: "Sale Amount", data: [76000] }],
          },
        },
      }),
      "30D",
    );
    expect(card(cards, "sales")?.trend).toBeNull();
  });

  it("All has no period before, so no card shows a change", () => {
    const cards = buildCards(executiveAnswer({ range: "all" }), "All");
    for (const c of cards) {
      for (const line of c.lines) expect(line.delta).toBeNull();
    }
  });

  it("only the numbers with a series to chart can be picked", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(cards.filter((c) => c.chart).map((c) => c.key)).toEqual([
      "sales",
      "commission",
      "conversions",
      "newMembers",
    ]);
    expect(card(cards, "sales")?.trend).toEqual([80000, 76000]);
    expect(card(cards, "members")?.trend).toBeNull();
  });
});

describe("buildChart", () => {
  it("1A: sales by month for 30D, in THB, the last month so far", () => {
    const answer = executiveAnswer();
    const chart = buildChart(answer, "30D", "sales");
    expect(chart.title).toBe("Sales through GoGoCash by month");
    expect(chart.bars.map((b) => [b.label, b.text])).toEqual([
      ["Sep", "1,240,160"],
      ["Oct so far", "1,240,159"],
    ]);
    expect(chart.sentence).toBe(
      `${day(answer.period.from)} to ${day(answer.period.to)}. October runs to ${day(answer.period.to)}. Amounts in THB.`,
    );
    expect(chart.empty).toBeNull();
    expect(chart.notYet).toBe(false);
  });

  it("1B: the chart follows the picked card", () => {
    const chart = buildChart(executiveAnswer(), "30D", "conversions");
    expect(chart.title).toBe("Conversions by month");
    expect(chart.bars.map((b) => b.text)).toEqual(["650", "634"]);
  });

  it("1C: the loading chart keeps the title it will have, by day or by month", () => {
    expect(chartTitle("7D", "sales")).toBe("Sales through GoGoCash by day");
    expect(chartTitle("Last month", "conversions")).toBe("Conversions by day");
    expect(chartTitle("90D", "newMembers")).toBe("New members by month");
  });

  it("says when other currencies are not in a THB chart", () => {
    const chart = buildChart(
      executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] }),
      "30D",
      "commission",
    );
    expect(chart.sentence).toMatch(
      /Amounts in THB; other currencies are not in this chart\.$/,
    );
  });

  it("leaves out the other-currencies note when another currency has no money", () => {
    const chart = buildChart(
      executiveAnswer({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 2, gmv: 0, payout: 0 },
        ],
      }),
      "30D",
      "sales",
    );
    expect(chart.sentence).toMatch(/ Amounts in THB\.$/);
  });

  it("draws a short window by day, a bar for every day", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-10-08T05:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    const chart = buildChart(answer, "7D", "conversions");
    expect(chart.title).toBe("Conversions by day");
    expect(chart.bars).toHaveLength(8);
    expect(chart.bars.slice(-2).map((b) => [b.label, b.value])).toEqual([
      ["14/10", 42],
      ["15/10", 39],
    ]);
    expect(chart.bars[0].value).toBe(0);
  });

  it("draws every day of a calendar month: 31, 30 or 28 bars, with no figures over them", () => {
    const months = [
      ["2026-09-30T17:00:00.000Z", "2026-10-31T16:59:59.999Z", 31, "31/10"],
      ["2026-08-31T17:00:00.000Z", "2026-09-30T16:59:59.999Z", 30, "30/09"],
      ["2026-01-31T17:00:00.000Z", "2026-02-28T16:59:59.999Z", 28, "28/02"],
    ] as const;
    for (const [from, to, days, last] of months) {
      const chart = buildChart(
        executiveAnswer({ period: { from, to } }),
        "Last month",
        "sales",
      );
      expect(chart.bars).toHaveLength(days);
      expect(chart.bars[chart.bars.length - 1].label).toBe(last);
      expect(chart.showValues).toBe(false);
    }
  });

  it("says so far only of a month the window stops inside", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-08-02T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const chart = buildChart(answer, "90D", "sales");
    expect(chart.bars.map((b) => b.label)).toEqual(["Sep", "Oct"]);
    expect(chart.sentence).not.toMatch(/runs to/);
  });

  it("1F: sales in another currency only: the THB chart says no THB sales, never that no partner sent a sale", () => {
    const answer = executiveAnswer();
    const stats = answer.statistics as NonNullable<typeof answer.statistics>;
    const zero = (bundle: typeof stats.day) => ({
      ...bundle,
      series: bundle.series.map((s) => ({ ...s, data: s.data.map(() => 0) })),
    });
    const myrOnly = executiveAnswer({
      kpis: {
        ...answer.kpis,
        current: {
          ...answer.kpis.current,
          conversionCount: 10,
          conversionTotalSaleAmount: 0,
          conversionTotalPayout: 0,
        },
      },
      currencyBreakdown: [
        { currency: "MYR", conversions: 10, gmv: 12000, payout: 300 },
      ],
      statistics: { ...stats, day: zero(stats.day), month: zero(stats.month) },
    });
    for (const key of ["sales", "commission"] as const) {
      const chart = buildChart(myrOnly, "30D", key);
      expect(chart.empty?.title).toBe("No THB sales in this period");
      expect(chart.empty?.text).not.toMatch(/No partner sent a sale/);
      expect(chart.empty?.text).toMatch(
        /other currencies are not in this chart/i,
      );
    }
  });

  it("counts new members from the registrations, by month", () => {
    const chart = buildChart(executiveAnswer(), "90D", "newMembers");
    expect(chart.title).toBe("New members by month");
    expect(chart.bars.map((b) => b.value)).toEqual([100, 212]);
  });

  it("All shows the last six months", () => {
    const months = ["01", "02", "03", "04", "05", "06", "07", "08"].map(
      (m) => `2026-${m}`,
    );
    const ones = months.map(() => 1);
    const answer = executiveAnswer({
      range: "all",
      statistics: {
        ...executiveAnswer().statistics,
        month: {
          description: "",
          categories: months,
          series: [{ name: "Sale Amount", data: ones }],
        },
      },
    });
    const chart = buildChart(answer, "All", "sales");
    expect(chart.bars.map((b) => b.label)).toEqual([
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
    ]);
    expect(chart.sentence).toMatch(/^The last 6 months\./);
  });

  it("1F: a period with no sales draws no bars and says why", () => {
    const answer = noSalesAnswer();
    const chart = buildChart(answer, "7D", "sales");
    expect(chart.title).toBe("Sales through GoGoCash by day");
    expect(chart.empty).toEqual({
      title: "No sales in this period",
      text: `No partner sent a sale between ${day(answer.period.from).slice(0, 5)} and ${day(answer.period.to)}.`,
    });
  });

  it("1E: a chart whose series the server does not send is Not available yet", () => {
    const chart = buildChart(
      executiveAnswer({ growth: undefined }),
      "30D",
      "newMembers",
    );
    expect(chart.notYet).toBe(true);
    expect(chart.bars).toEqual([]);
  });
});

describe("buildPartners", () => {
  it("lists where the sales came from with its share, and the total", () => {
    const partners = buildPartners(executiveAnswer());
    expect(
      partners.rows.map((row) => [
        row.initials,
        row.name,
        ...row.lines.map((l) => `${l.value} ${l.unit} · ${l.share}`),
      ]),
    ).toEqual([
      ["IA", "Involve Asia", "1,364,176.00 THB · 55% of sales"],
      ["AT", "AccessTrade", "620,080.00 THB · 25% of sales"],
      ["OP", "Optimise", "272,835.20 THB · 11% of sales"],
      ["IM", "Impact", "223,228.80 THB · 9% of sales"],
    ]);
    expect(partners.total.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "2,480,320.00 THB",
    ]);
  });

  it("lists every other currency apart: each share is of the same currency's sales", () => {
    const partners = buildPartners(
      executiveAnswer({
        currencyBreakdown: [THB_NOW, USD_NOW],
        networkBreakdown: [
          {
            ...executiveAnswer().networkBreakdown[0],
            moneyByCurrency: [
              { currency: "THB", conversions: 700, gmv: 1364176, payout: 1 },
              { currency: "USD", conversions: 57, gmv: 760.2, payout: 1 },
            ],
          },
        ],
      }),
    );
    expect(
      partners.rows[0].lines.map((l) => `${l.value} ${l.unit} · ${l.share}`),
    ).toEqual([
      "1,364,176.00 THB · 55% of THB sales",
      "760.20 USD · 50% of USD sales",
    ]);
    expect(partners.total.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "2,480,320.00 THB",
      "1,520.40 USD",
    ]);
  });

  it("a currency with no money is not counted, so the shares stay of all sales", () => {
    const partners = buildPartners(
      executiveAnswer({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 3, gmv: 0, payout: 0 },
        ],
      }),
    );
    expect(partners.rows[0].lines.map((l) => l.share)).toEqual([
      "55% of sales",
    ]);
  });
});

describe("buildBrands", () => {
  it("says the server picks the brands by conversions, and the page orders them by THB sales", () => {
    expect(brandsSentence(8)).toBe(
      "Ranked by THB sales, among the 8 brands with the most conversions.",
    );
    expect(brandsSentence(1)).toBe(
      "Ranked by THB sales, among the brands with the most conversions.",
    );
  });

  it("orders brands with the same THB sales by their conversions", () => {
    const answer = executiveAnswer();
    const [first] = answer.topOffers;
    const same = (offerId: number, name: string, conversions: number) => ({
      ...first,
      offerId,
      offerName: name,
      conversions,
      moneyByCurrency: [
        { currency: "THB", conversions, gmv: 1000, payout: 10 },
      ],
    });
    const brands = buildBrands({
      ...answer,
      topOffers: [same(1, "Fewer", 3), same(2, "More", 9)],
    });
    expect(brands.map((b) => b.name)).toEqual(["More", "Fewer"]);
  });

  it("pairs a brand's money with the page's by currency code, whatever its case", () => {
    const answer = executiveAnswer();
    const [first, second] = answer.topOffers;
    const brands = buildBrands({
      ...answer,
      topOffers: [
        second,
        {
          ...first,
          moneyByCurrency: [
            { currency: " thb ", conversions: 412, gmv: 806104, payout: 30580 },
          ],
        },
      ],
    });
    expect(brands[0].name).toBe("Shopee TH");
    expect(brands[0].sales.map((l) => l.share)).toEqual(["32.5%"]);
  });

  it("shows the top five by sales, with commission and conversions", () => {
    const brands = buildBrands(executiveAnswer());
    expect(brands.map((b) => b.name)).toEqual([
      "Shopee TH",
      "Lazada TH",
      "Agoda",
      "Klook",
      "Central Online",
    ]);
    const [shopee] = brands;
    expect(shopee.sales.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "806,104.00 THB",
    ]);
    expect(shopee.sales.map((l) => l.share)).toEqual(["32.5%"]);
    expect(shopee.commission).toEqual(["30,580.00 THB"]);
    expect(shopee.conversions).toBe("412");
    expect(shopee.initial).toBe("S");
  });

  it("draws a brand's logo only from an https address, else its initial", () => {
    const answer = executiveAnswer();
    const [first, second, third] = answer.topOffers;
    const brands = buildBrands({
      ...answer,
      topOffers: [
        { ...first, logoUrl: "https://cdn.example.com/shopee.png" },
        { ...second, logoUrl: "http://cdn.example.com/lazada.png" },
        { ...third, logoUrl: "javascript:alert(1)" },
      ],
    });
    expect(brands.map((b) => b.logoUrl)).toEqual([
      "https://cdn.example.com/shopee.png",
      null,
      null,
    ]);
  });
});

describe("buildRisks", () => {
  it("names the area and opens the page the risk is about", () => {
    const risks = buildRisks(executiveAnswer().alerts, () => true);
    expect(
      risks.map((r) => [r.severity, r.area, r.title, r.link?.label]),
    ).toEqual([
      [
        "High",
        "Money",
        "Aged withdrawals require review",
        "Open Withdraw requests",
      ],
      [
        "High",
        "Conversions",
        "Unknown conversion statuses require review",
        "Open Conversion lists",
      ],
      [
        "Medium",
        "Money",
        "Withdrawals waiting on member bank details",
        "Open Withdraw requests",
      ],
      ["Low", "Brands", "Live brand media is incomplete", "Open Brands"],
    ]);
    expect(risks[0].link?.href).toBe("/withdraw?status=pending");
  });

  it("reads a severity it does not know as Low, never High", () => {
    const [risk] = buildRisks(
      [
        {
          id: "odd",
          severity: "critical" as "high",
          title: "Odd",
          body: "",
          href: "/brands",
        },
      ],
      () => true,
    );
    expect([risk.severity, risk.tone]).toEqual(["Low", "neutral"]);
  });

  it("offers no link to a page the admin may not open, and never one off the admin", () => {
    const risks = buildRisks(
      [
        ...executiveAnswer().alerts,
        {
          id: "x",
          severity: "low",
          title: "Elsewhere",
          body: "",
          href: "https://example.com/withdraw",
        },
      ],
      (path) => path !== "/withdraw",
    );
    expect(risks.map((r) => r.link?.label ?? null)).toEqual([
      null,
      "Open Conversion lists",
      null,
      "Open Brands",
      null,
    ]);
  });
});

describe("export", () => {
  it("names the file after the period", () => {
    const answer = executiveAnswer();
    const dash = (iso: string) => day(iso).replace(/\//g, "-");
    expect(exportFileName("30D", answer.period)).toBe(
      `executive-overview-${dash(answer.period.from)}-to-${dash(answer.period.to)}.csv`,
    );
  });

  it("names All as all time, never as starting on 01/01/1970", () => {
    const answer = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-11-02T05:00:00.000Z",
      },
    });
    expect(exportFileName("All", answer.period)).toBe(
      "executive-overview-all-time-to-02-11-2026.csv",
    );
    const csv = buildExportCsv({
      range: "All",
      period: answer.period,
      cards: buildCards(answer, "All"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    });
    expect(csv.split("\r\n")[1]).toBe('Period,"All time, to 02/11/2026",,,');
    expect(csv).not.toContain("1970");
  });

  it("writes every number the page shows, Not available yet included, one line per currency", () => {
    const answer = executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] });
    const csv = buildExportCsv({
      range: "30D",
      period: answer.period,
      cards: buildCards(answer, "30D"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("Section,Item,Value,Unit,Change or note");
    expect(lines[1]).toBe(
      `Period,${day(answer.period.from)} to ${day(answer.period.to)},,,`,
    );
    // The report says which brands it lists, as the page does.
    expect(lines).toContain(
      'Top brands by sales,"Ranked by THB sales, among the 6 brands with the most conversions.",,,',
    );
    expect(lines).toContain(
      "Scorecard,Sales through GoGoCash,2480320.00,THB,Up 8.2%",
    );
    expect(lines).toContain("Scorecard,Sales through GoGoCash,1520.40,USD,");
    expect(lines).toContain(
      "Scorecard,Cashback to members,Not available yet,,",
    );
    expect(lines).toContain("Scorecard,GoGoCash's share,Not available yet,,");
    expect(lines).toContain(
      "By partner,Involve Asia,1364176.00,THB,55% of THB sales",
    );
    expect(lines).toContain("By partner,Total,1520.40,USD,");
    expect(lines).toContain(
      "Top brands by sales,Shopee TH: sales,806104.00,THB,32.5% of THB sales",
    );
    expect(lines).toContain(
      "Top brands by sales,Shopee TH: commission,30580.00,THB,",
    );
    expect(lines).toContain("Top brands by sales,Shopee TH: conversions,412,,");
  });
});
