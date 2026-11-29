import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Fetch } from "@limen/preflight";

import { requestTransaction, RequestError, stoppedReason } from "./request.ts";

const LINK = "https://pay.example/solana-pay?order=7";
const ACCOUNT = "3vMQ3uubVTa1BQf9cQE5FETCDhSP5ZbLjfv87zvvMe7p";

// A link that answers with the given body, as text.
const answering =
  (body: () => Promise<unknown>): Fetch =>
  async (url) => ({
    ok: true,
    status: 200,
    url,
    text: JSON.stringify(await body()),
  });

async function reasonOf(fetch: Fetch): Promise<string> {
  try {
    await requestTransaction(fetch, LINK, ACCOUNT, 50);
  } catch (error) {
    assert.ok(error instanceof RequestError);
    return `${error.reason}: ${error.message}`;
  }
  return "answered";
}

describe("m10: the transaction request link has a time limit", () => {
  it("times out a link that never answers", async () => {
    assert.equal(
      await reasonOf(() => new Promise(() => {})),
      "timeout: the link did not answer within 0.05 seconds",
    );
  });

  it("times out a link whose body never arrives", async () => {
    assert.equal(
      await reasonOf(answering(() => new Promise(() => {}))),
      "timeout: the link did not answer within 0.05 seconds",
    );
  });

  it("reads a link that answers in time", async () => {
    const answer = await requestTransaction(
      answering(async () => ({ transaction: "AQ==", message: "Thanks" })),
      LINK,
      ACCOUNT,
      50,
    );
    assert.deepEqual(answer, { transaction: "AQ==", message: "Thanks" });
  });

  it("still says when the body is not JSON", async () => {
    assert.equal(
      await reasonOf(async (url) => ({
        ok: true,
        status: 200,
        url,
        text: "Unexpected <html>",
      })),
      "not-json: the link did not answer with JSON",
    );
  });
});

describe("re-audit 2, item 7: a redirected request is refused", () => {
  const REDIRECTED =
    "redirected: the request was redirected to another address, so limen will not show what it answered";
  // A link that answers a transaction from the given final URL.
  const from =
    (url: string): Fetch =>
    async () => ({
      ok: true,
      status: 200,
      url,
      text: JSON.stringify({ transaction: "AQ==" }),
    });

  it("refuses an answer from another host", async () => {
    assert.equal(
      await reasonOf(from("https://elsewhere.example/solana-pay?order=7")),
      REDIRECTED,
    );
  });

  it("refuses an answer from another path or query on the same host", async () => {
    assert.equal(
      await reasonOf(from("https://pay.example/other?order=7")),
      REDIRECTED,
    );
    assert.equal(
      await reasonOf(from("https://pay.example/solana-pay?order=8")),
      REDIRECTED,
    );
  });

  it("refuses an answer that gives no final URL, or one written differently", async () => {
    // No final URL is not called a redirect: limen cannot tell where the
    // answer came from (the audit of 6c4e64e, Major 9).
    assert.equal(
      await reasonOf(from("")),
      "no-final-url: the answer gave no final URL, so limen cannot confirm it came from the link and will not show what it answered",
    );
    // Audit of 451aa8d, Major 2: WHATWG-equivalent URLs keep the exact-text
    // refusal without claiming another destination.
    for (const equivalent of [
      "https://PAY.example/solana-pay?order=7",
      "https://pay.example:443/solana-pay?order=7",
      "https://pay.example/a/../solana-pay?order=7",
    ]) {
      assert.equal(
        await reasonOf(from(equivalent)),
        "url-not-exact: the final URL was not written exactly as configured, so limen will not show what it answered",
      );
    }
    assert.equal(
      await reasonOf(from("not a url")),
      "no-final-url: the final URL or request link is not a valid URL, so limen cannot confirm the answer came from the link and will not show what it answered",
    );
  });

  it("reads an answer from the link itself, whose fragment is never sent", async () => {
    assert.equal(await reasonOf(from(LINK)), "answered");
    const answer = await requestTransaction(
      from(LINK),
      `${LINK}#top`,
      ACCOUNT,
      50,
    );
    assert.deepEqual(answer, { transaction: "AQ==", message: null });
  });

  it("swept: says limen could not tell when HTTP status, link or stop reason is absent", async () => {
    assert.equal(
      await reasonOf(
        async (url) =>
          ({
            ok: false,
            url,
            text: "{}",
          }) as never,
      ),
      "http: the answer gave no HTTP status, so limen could not tell whether the request succeeded",
    );
    await assert.rejects(
      requestTransaction(from("https://pay.example/"), "", ACCOUNT, 50),
      {
        reason: "http",
        message:
          "limen was given no request link, so limen could not tell where to ask",
      },
    );
    for (const blank of [
      new Error(""),
      new Error("   "),
      "",
      "  ",
      null,
      undefined,
      {},
    ]) {
      assert.equal(
        stoppedReason(blank),
        "limen could not tell why the request stopped",
      );
    }
    assert.equal(
      await reasonOf(async () => null as never),
      "http: the answer is not an object",
    );
    assert.equal(
      await reasonOf(async (url) => ({ ok: true, status: 200, url }) as never),
      "http: the answer's body is not text",
    );
    assert.equal(
      await reasonOf(async (url) => ({
        ok: false,
        status: 201,
        url,
        text: "{}",
      })),
      "http: the answer was not marked ok, so limen could not tell whether the request succeeded",
    );
    assert.equal(
      await reasonOf(async (url) => ({
        ok: true,
        status: 200,
        url,
        text: '{"transaction":7}',
      })),
      "no-transaction: the answer's transaction field is not text",
    );
    assert.equal(
      await reasonOf(async (url) => ({
        ok: true,
        status: 200,
        url,
        text: '{"transaction":""}',
      })),
      "no-transaction: the answer holds no transaction",
    );
  });
});
