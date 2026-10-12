import { describe, expect, it } from "vitest";
import { groupByCategory, trackerCategory } from "./trackerCategory";

describe("trackerCategory", () => {
  it("knows a listed domain and its subdomains", () => {
    expect(trackerCategory("doubleclick.net")).toBe("advertising");
    expect(trackerCategory("stats.g.doubleclick.net")).toBe("advertising");
    expect(trackerCategory("www.google-analytics.com")).toBe("analytics");
    expect(trackerCategory("connect.facebook.net")).toBe("social");
  });

  it("does not match a host that merely ends in the same letters", () => {
    expect(trackerCategory("notdoubleclick.net")).toBe("other");
  });

  it("calls everything else other", () => {
    expect(trackerCategory("example.org")).toBe("other");
    expect(trackerCategory("localhost")).toBe("other");
  });
});

describe("groupByCategory", () => {
  it("groups in a fixed order, drops empty groups and keeps the order inside", () => {
    const groups = groupByCategory([
      { host: "x.example", count: 9 },
      { host: "facebook.net", count: 5 },
      { host: "doubleclick.net", count: 4 },
      { host: "criteo.com", count: 1 },
    ]);
    expect(groups.map((g) => g.category)).toEqual(["advertising", "social", "other"]);
    expect(groups[0].items.map((i) => i.host)).toEqual(["doubleclick.net", "criteo.com"]);
  });
});
