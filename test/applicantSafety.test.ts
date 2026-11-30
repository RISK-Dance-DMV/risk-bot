/**
 * The two ways an applicant could get a second, contradictory email.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  editMessage: vi.fn(async () => {}),
  postMessage: vi.fn(async () => ({ id: "m" })),
  postToChannelByName: vi.fn(async () => ({ id: "m", channelId: "c" })),
  alertDirectors: vi.fn(async (_env: unknown, _text: string) => {}),
  setCardState: vi.fn(async (_env: unknown, record: unknown) => record),
  announceOnCard: vi.fn(async () => {}),
  record: undefined as unknown,
}));
vi.mock("../src/discord/rest", () => ({
  editMessage: mocks.editMessage,
  postMessage: mocks.postMessage,
  postToChannelByName: mocks.postToChannelByName,
  alertDirectors: mocks.alertDirectors,
}));
vi.mock("../src/appsScript", () => ({
  getForms: async () => ({ audition: { emailColumn: "B" } }),
  readAuditions: async () => ({ headers: [], rows: [{ row: 9, values: ["ts", "ada@example.com"] }] }),
  readApplications: async () => ({
    headers: ["Timestamp", "", "Email Address", "Type", "Name"],
    rows: [{ row: 2, values: ["ts", "", "ada@example.com", "Dancer", "Ada"] }],
  }),
}));
vi.mock("../src/applications/intake", () => ({
  getRecord: async () => mocks.record,
  headersOk: async () => true,
  setCardState: mocks.setCardState,
  announceOnCard: mocks.announceOnCard,
}));
vi.mock("../src/applications/videos", () => ({ collectAuditionVideos: async () => [] }));

import { handleAuditionSubmit } from "../src/applications/auditions";
import { approveDraft, withdrawDraft } from "../src/drafts/service";
import type { Env } from "../src/env";

function envWith(entries: Record<string, string> = {}): Env {
  const store = new Map(Object.entries({ "config:features.applications": "true", ...entries }));
  return {
    KV: {
      get: async (k: string, t?: string) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async () => ({ keys: [], list_complete: true }),
    },
  } as unknown as Env;
}

beforeEach(() => {
  mocks.setCardState.mockClear();
  mocks.alertDirectors.mockClear();
});

describe("a corrected outcome", () => {
  it("withdraws the earlier draft, so it can't be approved and sent", async () => {
    const pending = {
      id: "d1",
      kind: "rejection",
      state: "pending",
      content: "Sorry.",
      target: { kind: "email", to: "ada@example.com", subject: "RISK" },
      confirmation: { guild: "community", channel: "audition-review" },
      createdAt: "2026-11-20T00:00:00.000Z",
    };
    const env = envWith({ "draft:d1": JSON.stringify(pending) });
    expect(await withdrawDraft(env, "d1", "dir")).toBe(true);
    const approved = await approveDraft(env, "d1", "dir");
    expect(approved.ok).toBe(false);
  });

  it("leaves a draft that has already gone out alone", async () => {
    const sent = {
      id: "d2",
      kind: "rejection",
      state: "published",
      content: "Sorry.",
      target: { kind: "email", to: "ada@example.com", subject: "RISK" },
      confirmation: { guild: "community", channel: "audition-review" },
      createdAt: "2026-11-20T00:00:00.000Z",
    };
    const env = envWith({ "draft:d2": JSON.stringify(sent) });
    expect(await withdrawDraft(env, "d2", "dir")).toBe(false);
  });
});

describe("an audition sent in after the outcome email went out", () => {
  it("leaves the card closed, and tells the directors once", async () => {
    mocks.record = {
      row: 2,
      method: "risk_process",
      state: "closed",
      outcome: { outcome: "rejected", by: "d", at: "x", sentAt: "2026-11-25T00:00:00.000Z" },
    };
    await handleAuditionSubmit(envWith(), 9);
    expect(mocks.setCardState).not.toHaveBeenCalled();
    expect(mocks.alertDirectors).toHaveBeenCalledTimes(1);
    expect(String(mocks.alertDirectors.mock.calls[0]![1])).toMatch(/stays closed/);
  });

  it("still reopens a card that closed only because time ran out", async () => {
    mocks.record = { row: 2, method: "risk_process", state: "closed" };
    await handleAuditionSubmit(envWith(), 9);
    expect(mocks.setCardState).toHaveBeenCalledTimes(1);
  });
});
